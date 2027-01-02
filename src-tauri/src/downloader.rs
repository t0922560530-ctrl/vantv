use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use futures_util::StreamExt;
use once_cell::sync::Lazy;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE, USER_AGENT};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::Manager;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Semaphore;
use url::Url;

type Aes128CbcDec = cbc::Decryptor<aes::Aes128>;

const DEFAULT_USER_AGENT: &str = "Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

static TASK_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DownloadTaskStatus {
    pub task_id: String,
    pub filename: String,
    pub url: String,
    pub status: String, // pending, fetching_playlist, downloading, merging, completed, failed, cancelled
    pub progress: f32,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub completed_segments: usize,
    pub total_segments: usize,
    pub temp_path: Option<String>,
    pub saved_path: Option<String>,
    pub mime_type: String,
    pub error: Option<String>,
}

struct TaskRecord {
    status: DownloadTaskStatus,
    cancel_flag: Arc<AtomicBool>,
}

static DOWNLOAD_TASKS: Lazy<Mutex<HashMap<String, TaskRecord>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Serialize, Deserialize, Debug)]
pub struct StartDownloadResponse {
    pub task_id: String,
    pub filename: String,
}

#[derive(Debug, Clone)]
struct HlsKeyInfo {
    uri: String,
    iv: Option<[u8; 16]>,
}

#[derive(Debug, Clone)]
struct HlsSegment {
    sequence: u64,
    url: String,
    key: Option<HlsKeyInfo>,
}

#[derive(Debug)]
struct ParsedMediaPlaylist {
    init_map_url: Option<String>,
    segments: Vec<HlsSegment>,
}

pub fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\r' | '\n' | '\t' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    let truncated: String = trimmed.chars().take(80).collect();
    let final_name = truncated.trim().to_string();
    if final_name.is_empty() {
        "vantv_video".to_string()
    } else {
        final_name
    }
}

fn ensure_unique_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let ext = path.extension().and_then(|s| s.to_str());
    for i in 1..10000 {
        let next_name = match ext {
            Some(e) if !e.is_empty() => format!("{} ({}).{}", stem, i, e),
            _ => format!("{} ({})", stem, i),
        };
        let next_path = dir.join(next_name);
        if !next_path.exists() {
            return next_path;
        }
    }
    dir.join(format!(
        "{}_{}",
        stem,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ))
}

fn update_task<F>(task_id: &str, f: F)
where
    F: FnOnce(&mut DownloadTaskStatus),
{
    if let Ok(mut map) = DOWNLOAD_TASKS.lock() {
        if let Some(record) = map.get_mut(task_id) {
            f(&mut record.status);
        }
    }
}

fn build_http_client(
    extra_headers: Option<&HashMap<String, String>>,
    timeout_secs: u64,
) -> Result<reqwest::Client, String> {
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static(DEFAULT_USER_AGENT));
    if let Some(hmap) = extra_headers {
        for (k, v) in hmap {
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(v),
            ) {
                headers.insert(name, val);
            }
        }
    }
    reqwest::Client::builder()
        .default_headers(headers)
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("无法初始化下载客户端: {}", e))
}

fn parse_attr_value(line: &str, attr: &str) -> Option<String> {
    let needle = format!("{}=", attr);
    let start = line.find(&needle)? + needle.len();
    let rest = &line[start..];
    if let Some(stripped) = rest.strip_prefix('"') {
        let end = stripped.find('"')?;
        Some(stripped[..end].to_string())
    } else {
        let end = rest.find(',').unwrap_or(rest.len());
        Some(rest[..end].trim().to_string())
    }
}

fn parse_hex_iv(hex_str: &str) -> Option<[u8; 16]> {
    let cleaned = hex_str
        .trim()
        .strip_prefix("0x")
        .or_else(|| hex_str.trim().strip_prefix("0X"))
        .unwrap_or(hex_str.trim());
    let padded = if cleaned.len() < 32 {
        format!("{:0>32}", cleaned)
    } else {
        cleaned[cleaned.len() - 32..].to_string()
    };
    let mut iv = [0u8; 16];
    for i in 0..16 {
        iv[i] = u8::from_str_radix(&padded[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(iv)
}

fn parse_master_playlist(content: &str, base_url: &Url) -> Option<String> {
    let lines: Vec<&str> = content.lines().map(|l| l.trim()).collect();
    let mut best_bw: u64 = 0;
    let mut best_url: Option<String> = None;
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        if line.starts_with("#EXT-X-STREAM-INF:") {
            let bw = parse_attr_value(line, "BANDWIDTH")
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0);
            let mut j = i + 1;
            while j < lines.len() && (lines[j].is_empty() || lines[j].starts_with('#')) {
                j += 1;
            }
            if j < lines.len() {
                if let Ok(resolved) = base_url.join(lines[j]) {
                    if best_url.is_none() || bw >= best_bw {
                        best_bw = bw;
                        best_url = Some(resolved.to_string());
                    }
                }
            }
            i = j;
        }
        i += 1;
    }
    best_url
}

fn parse_media_playlist(content: &str, base_url: &Url) -> ParsedMediaPlaylist {
    let mut media_sequence: u64 = 0;
    let mut current_key: Option<HlsKeyInfo> = None;
    let mut init_map_url: Option<String> = None;
    let mut segments: Vec<HlsSegment> = Vec::new();
    let mut seg_offset: u64 = 0;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(seq_str) = line.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
            if let Ok(seq) = seq_str.trim().parse::<u64>() {
                media_sequence = seq;
            }
            continue;
        }
        if line.starts_with("#EXT-X-KEY:") {
            let method = parse_attr_value(line, "METHOD").unwrap_or_default();
            if method.eq_ignore_ascii_case("NONE") {
                current_key = None;
            } else if method.eq_ignore_ascii_case("AES-128") {
                if let Some(uri_raw) = parse_attr_value(line, "URI") {
                    if let Ok(resolved) = base_url.join(&uri_raw) {
                        let iv = parse_attr_value(line, "IV").and_then(|s| parse_hex_iv(&s));
                        current_key = Some(HlsKeyInfo {
                            uri: resolved.to_string(),
                            iv,
                        });
                    }
                }
            }
            continue;
        }
        if line.starts_with("#EXT-X-MAP:") {
            if init_map_url.is_none() {
                if let Some(uri_raw) = parse_attr_value(line, "URI") {
                    if let Ok(resolved) = base_url.join(&uri_raw) {
                        init_map_url = Some(resolved.to_string());
                    }
                }
            }
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        if let Ok(resolved) = base_url.join(line) {
            segments.push(HlsSegment {
                sequence: media_sequence + seg_offset,
                url: resolved.to_string(),
                key: current_key.clone(),
            });
            seg_offset += 1;
        }
    }

    ParsedMediaPlaylist {
        init_map_url,
        segments,
    }
}

fn decrypt_aes128_cbc(data: &[u8], key: &[u8], iv: &[u8; 16]) -> Result<Vec<u8>, String> {
    if key.len() != 16 {
        return Err(format!("AES-128 密钥长度无效: {}", key.len()));
    }
    if data.is_empty() || data.len() % 16 != 0 {
        return Ok(data.to_vec());
    }
    let mut buf = data.to_vec();
    match Aes128CbcDec::new_from_slices(key, iv)
        .map_err(|e| format!("初始化 AES 解密器失败: {:?}", e))?
        .decrypt_padded_mut::<Pkcs7>(&mut buf)
    {
        Ok(decrypted) => Ok(decrypted.to_vec()),
        Err(_) => {
            // Fallback: try raw CBC without PKCS7 unpadding if server padded non-standardly
            let mut raw_buf = data.to_vec();
            use aes::cipher::block_padding::NoPadding;
            let dec = Aes128CbcDec::new_from_slices(key, iv)
                .map_err(|e| format!("初始化 AES 解密器失败: {:?}", e))?
                .decrypt_padded_mut::<NoPadding>(&mut raw_buf)
                .map_err(|e| format!("AES 解密失败: {:?}", e))?;
            Ok(dec.to_vec())
        }
    }
}

fn detect_extension_and_mime(url: &str, content_type: Option<&str>) -> (&'static str, &'static str) {
    let lower_url = url.to_lowercase();
    let path_only = lower_url.split('?').next().unwrap_or(&lower_url);
    if path_only.ends_with(".mp4") || path_only.ends_with(".m4v") {
        return ("mp4", "video/mp4");
    }
    if path_only.ends_with(".mkv") {
        return ("mkv", "video/x-matroska");
    }
    if path_only.ends_with(".webm") {
        return ("webm", "video/webm");
    }
    if path_only.ends_with(".flv") {
        return ("flv", "video/x-flv");
    }
    if path_only.ends_with(".ts") {
        return ("ts", "video/mp2t");
    }
    if let Some(ct) = content_type {
        let ct_lower = ct.to_lowercase();
        if ct_lower.contains("mp4") {
            return ("mp4", "video/mp4");
        }
        if ct_lower.contains("webm") {
            return ("webm", "video/webm");
        }
        if ct_lower.contains("matroska") {
            return ("mkv", "video/x-matroska");
        }
        if ct_lower.contains("mp2t") {
            return ("ts", "video/mp2t");
        }
    }
    ("mp4", "video/mp4")
}

async fn fetch_bytes_with_retry(
    client: &reqwest::Client,
    url: &str,
    cancel_flag: &AtomicBool,
    max_retries: usize,
) -> Result<Vec<u8>, String> {
    let mut last_err = String::from("下载失败");
    for attempt in 0..max_retries {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("下载已取消".to_string());
        }
        match client.get(url).send().await {
            Ok(resp) => {
                if resp.status().is_success() {
                    match resp.bytes().await {
                        Ok(b) => return Ok(b.to_vec()),
                        Err(e) => last_err = format!("读取分片失败: {}", e),
                    }
                } else {
                    last_err = format!("HTTP {}", resp.status().as_u16());
                }
            }
            Err(e) => {
                last_err = format!("网络错误: {}", e);
            }
        }
        if attempt + 1 < max_retries {
            tokio::time::sleep(std::time::Duration::from_millis(500 * (attempt as u64 + 1))).await;
        }
    }
    Err(last_err)
}

async fn resolve_target_dir(app: &tauri::AppHandle) -> Result<(PathBuf, bool), String> {
    #[cfg(target_os = "android")]
    {
        let cache_dir = app
            .path()
            .cache_dir()
            .map_err(|e| format!("无法获取缓存目录: {}", e))?;
        let dir = cache_dir.join("downloads");
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|e| format!("无法创建下载缓存目录: {}", e))?;
        Ok((dir, true))
    }

    #[cfg(not(target_os = "android"))]
    {
        let base_dir = app
            .path()
            .download_dir()
            .or_else(|_| app.path().app_data_dir())
            .map_err(|e| format!("无法获取下载目录: {}", e))?;
        let dir = base_dir.join("vantv");
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|e| format!("无法创建下载目录: {}", e))?;
        Ok((dir, false))
    }
}

async fn run_video_download_task(
    app: tauri::AppHandle,
    task_id: String,
    url: String,
    base_filename: String,
    headers: Option<HashMap<String, String>>,
    cancel_flag: Arc<AtomicBool>,
) {
    let result = run_video_download_inner(
        &app,
        &task_id,
        &url,
        &base_filename,
        headers.as_ref(),
        &cancel_flag,
    )
    .await;

    match result {
        Ok((final_name, mime_type, output_path, is_android_temp)) => {
            update_task(&task_id, |s| {
                s.filename = final_name;
                s.mime_type = mime_type;
                s.progress = 100.0;
                s.status = "completed".to_string();
                if is_android_temp {
                    s.temp_path = Some(output_path.to_string_lossy().to_string());
                } else {
                    s.saved_path = Some(output_path.to_string_lossy().to_string());
                }
            });
        }
        Err(err_msg) => {
            let is_cancelled = cancel_flag.load(Ordering::Relaxed);
            update_task(&task_id, |s| {
                if is_cancelled {
                    s.status = "cancelled".to_string();
                    s.error = Some("已取消下载".to_string());
                } else {
                    s.status = "failed".to_string();
                    s.error = Some(err_msg);
                }
            });
        }
    }
}

async fn run_video_download_inner(
    app: &tauri::AppHandle,
    task_id: &str,
    video_url: &str,
    base_filename: &str,
    headers: Option<&HashMap<String, String>>,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<(String, String, PathBuf, bool), String> {
    update_task(task_id, |s| {
        s.status = "fetching_playlist".to_string();
    });

    let (target_dir, is_android_temp) = resolve_target_dir(app).await?;
    let client = build_http_client(headers, 30)?;

    let response = client
        .get(video_url)
        .send()
        .await
        .map_err(|e| format!("无法连接视频地址: {}", e))?;

    if !response.status().is_success() {
        return Err(format!("视频源返回错误状态码: HTTP {}", response.status().as_u16()));
    }

    let final_url = response.url().clone();
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let total_bytes_header = response.content_length();

    let url_looks_m3u8 = final_url.path().to_lowercase().contains(".m3u8")
        || video_url.to_lowercase().contains(".m3u8");
    let ct_looks_m3u8 = content_type
        .as_deref()
        .map(|ct| {
            let l = ct.to_lowercase();
            l.contains("mpegurl") || l.contains("m3u8")
        })
        .unwrap_or(false);

    if url_looks_m3u8 || ct_looks_m3u8 {
        let playlist_text = response
            .text()
            .await
            .map_err(|e| format!("读取播放列表失败: {}", e))?;

        if !playlist_text.trim_start().starts_with("#EXTM3U") {
            return Err("无效的 M3U8 播放列表内容".to_string());
        }

        // Handle master playlist -> select highest bandwidth variant
        let (media_text, media_base_url) = if playlist_text.contains("#EXT-X-STREAM-INF") {
            let variant_url = parse_master_playlist(&playlist_text, &final_url)
                .ok_or_else(|| "无法解析 M3U8 主播放列表".to_string())?;
            let var_resp = client
                .get(&variant_url)
                .send()
                .await
                .map_err(|e| format!("获取子播放列表失败: {}", e))?;
            if !var_resp.status().is_success() {
                return Err(format!(
                    "子播放列表返回 HTTP {}",
                    var_resp.status().as_u16()
                ));
            }
            let var_final_url = var_resp.url().clone();
            let var_text = var_resp
                .text()
                .await
                .map_err(|e| format!("读取子播放列表失败: {}", e))?;
            (var_text, var_final_url)
        } else {
            (playlist_text, final_url)
        };

        let parsed = parse_media_playlist(&media_text, &media_base_url);
        if parsed.segments.is_empty() {
            return Err("M3U8 中未找到可下载的视频分片".to_string());
        }

        let (ext, mime_type) = if parsed.init_map_url.is_some() {
            ("mp4", "video/mp4")
        } else {
            ("ts", "video/mp2t")
        };
        let final_filename = format!("{}.{}", base_filename, ext);
        let total_segments = parsed.segments.len();

        update_task(task_id, |s| {
            s.filename = final_filename.clone();
            s.mime_type = mime_type.to_string();
            s.total_segments = total_segments;
            s.status = "downloading".to_string();
        });

        let seg_temp_dir = target_dir.join(format!("{}_segs", task_id));
        tokio::fs::create_dir_all(&seg_temp_dir)
            .await
            .map_err(|e| format!("无法创建临时分片目录: {}", e))?;

        // Fetch unique AES-128 keys upfront
        let mut key_cache: HashMap<String, Vec<u8>> = HashMap::new();
        for seg in &parsed.segments {
            if let Some(ref key_info) = seg.key {
                if !key_cache.contains_key(&key_info.uri) {
                    let key_bytes =
                        fetch_bytes_with_retry(&client, &key_info.uri, cancel_flag, 3).await?;
                    key_cache.insert(key_info.uri.clone(), key_bytes);
                }
            }
        }
        let key_cache = Arc::new(key_cache);

        // Fetch optional fMP4 init segment
        let init_seg_path = if let Some(ref map_url) = parsed.init_map_url {
            let init_bytes = fetch_bytes_with_retry(&client, map_url, cancel_flag, 3).await?;
            let p = seg_temp_dir.join("init.bin");
            tokio::fs::write(&p, &init_bytes)
                .await
                .map_err(|e| format!("写入初始化分片失败: {}", e))?;
            Some(p)
        } else {
            None
        };

        // Download segments concurrently (up to 4 concurrent)
        let semaphore = Arc::new(Semaphore::new(4));
        let completed_count = Arc::new(AtomicU64::new(0));
        let bytes_count = Arc::new(AtomicU64::new(0));
        let mut handles = Vec::with_capacity(total_segments);

        for (idx, seg) in parsed.segments.into_iter().enumerate() {
            let permit = semaphore
                .clone()
                .acquire_owned()
                .await
                .map_err(|_| "下载调度失败".to_string())?;
            if cancel_flag.load(Ordering::Relaxed) {
                drop(permit);
                let _ = tokio::fs::remove_dir_all(&seg_temp_dir).await;
                return Err("下载已取消".to_string());
            }

            let client_c = client.clone();
            let cancel_c = cancel_flag.clone();
            let key_cache_c = key_cache.clone();
            let seg_dir_c = seg_temp_dir.clone();
            let completed_c = completed_count.clone();
            let bytes_c = bytes_count.clone();
            let task_id_c = task_id.to_string();

            let handle = tokio::spawn(async move {
                let _permit = permit;
                let raw = fetch_bytes_with_retry(&client_c, &seg.url, &cancel_c, 3).await?;
                let final_bytes = if let Some(ref key_info) = seg.key {
                    let key_bytes = key_cache_c
                        .get(&key_info.uri)
                        .ok_or_else(|| "找不到解密密钥".to_string())?;
                    let iv = key_info.iv.unwrap_or_else(|| {
                        let mut seq_iv = [0u8; 16];
                        seq_iv[8..16].copy_from_slice(&seg.sequence.to_be_bytes());
                        seq_iv
                    });
                    decrypt_aes128_cbc(&raw, key_bytes, &iv)?
                } else {
                    raw
                };

                let seg_path = seg_dir_c.join(format!("seg_{:06}.bin", idx));
                tokio::fs::write(&seg_path, &final_bytes)
                    .await
                    .map_err(|e| format!("保存分片 {} 失败: {}", idx, e))?;

                let done = completed_c.fetch_add(1, Ordering::Relaxed) + 1;
                let total_dl =
                    bytes_c.fetch_add(final_bytes.len() as u64, Ordering::Relaxed)
                        + final_bytes.len() as u64;
                let pct = ((done as f32 / total_segments as f32) * 95.0).min(95.0);
                update_task(&task_id_c, |s| {
                    s.completed_segments = done as usize;
                    s.downloaded_bytes = total_dl;
                    s.progress = pct;
                });
                Ok::<(), String>(())
            });
            handles.push(handle);
        }

        let mut first_err: Option<String> = None;
        for h in handles {
            match h.await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => {
                    if first_err.is_none() {
                        first_err = Some(e);
                    }
                }
                Err(e) => {
                    if first_err.is_none() {
                        first_err = Some(format!("下载任务异常: {}", e));
                    }
                }
            }
        }

        if let Some(err) = first_err {
            let _ = tokio::fs::remove_dir_all(&seg_temp_dir).await;
            return Err(err);
        }

        if cancel_flag.load(Ordering::Relaxed) {
            let _ = tokio::fs::remove_dir_all(&seg_temp_dir).await;
            return Err("下载已取消".to_string());
        }

        update_task(task_id, |s| {
            s.status = "merging".to_string();
            s.progress = 96.0;
        });

        let output_path = if is_android_temp {
            target_dir.join(format!("{}_{}", task_id, final_filename))
        } else {
            ensure_unique_path(&target_dir, &final_filename)
        };

        let out_file = tokio::fs::File::create(&output_path)
            .await
            .map_err(|e| format!("无法创建输出文件: {}", e))?;
        let mut writer = tokio::io::BufWriter::with_capacity(64 * 1024, out_file);

        let mut buf = vec![0u8; 64 * 1024];
        if let Some(init_path) = init_seg_path {
            let mut f = tokio::fs::File::open(&init_path)
                .await
                .map_err(|e| format!("读取初始化分片失败: {}", e))?;
            loop {
                let n = f
                    .read(&mut buf)
                    .await
                    .map_err(|e| format!("合并初始化分片失败: {}", e))?;
                if n == 0 {
                    break;
                }
                writer
                    .write_all(&buf[..n])
                    .await
                    .map_err(|e| format!("写入输出文件失败: {}", e))?;
            }
        }

        for idx in 0..total_segments {
            if cancel_flag.load(Ordering::Relaxed) {
                drop(writer);
                let _ = tokio::fs::remove_file(&output_path).await;
                let _ = tokio::fs::remove_dir_all(&seg_temp_dir).await;
                return Err("下载已取消".to_string());
            }
            let seg_path = seg_temp_dir.join(format!("seg_{:06}.bin", idx));
            let mut f = tokio::fs::File::open(&seg_path)
                .await
                .map_err(|e| format!("读取分片 {} 失败: {}", idx, e))?;
            loop {
                let n = f
                    .read(&mut buf)
                    .await
                    .map_err(|e| format!("合并分片 {} 失败: {}", idx, e))?;
                if n == 0 {
                    break;
                }
                writer
                    .write_all(&buf[..n])
                    .await
                    .map_err(|e| format!("写入输出文件失败: {}", e))?;
            }
        }

        writer
            .flush()
            .await
            .map_err(|e| format!("保存输出文件失败: {}", e))?;
        drop(writer);
        let _ = tokio::fs::remove_dir_all(&seg_temp_dir).await;

        Ok((
            final_filename,
            mime_type.to_string(),
            output_path,
            is_android_temp,
        ))
    } else {
        // Direct video file download via streaming
        let (ext, mime_type) =
            detect_extension_and_mime(final_url.as_str(), content_type.as_deref());
        let final_filename = format!("{}.{}", base_filename, ext);

        update_task(task_id, |s| {
            s.filename = final_filename.clone();
            s.mime_type = mime_type.to_string();
            s.total_bytes = total_bytes_header;
            s.status = "downloading".to_string();
        });

        let output_path = if is_android_temp {
            target_dir.join(format!("{}_{}", task_id, final_filename))
        } else {
            ensure_unique_path(&target_dir, &final_filename)
        };

        let out_file = tokio::fs::File::create(&output_path)
            .await
            .map_err(|e| format!("无法创建输出文件: {}", e))?;
        let mut writer = tokio::io::BufWriter::with_capacity(64 * 1024, out_file);
        let mut stream = response.bytes_stream();
        let mut downloaded: u64 = 0;

        while let Some(chunk_res) = stream.next().await {
            if cancel_flag.load(Ordering::Relaxed) {
                drop(writer);
                let _ = tokio::fs::remove_file(&output_path).await;
                return Err("下载已取消".to_string());
            }
            let chunk = chunk_res.map_err(|e| format!("下载数据流中断: {}", e))?;
            writer
                .write_all(&chunk)
                .await
                .map_err(|e| format!("写入视频文件失败: {}", e))?;
            downloaded += chunk.len() as u64;
            let pct = match total_bytes_header {
                Some(total) if total > 0 => ((downloaded as f32 / total as f32) * 99.0).min(99.0),
                _ => 0.0,
            };
            update_task(task_id, |s| {
                s.downloaded_bytes = downloaded;
                s.progress = pct;
            });
        }

        writer
            .flush()
            .await
            .map_err(|e| format!("保存视频文件失败: {}", e))?;

        Ok((
            final_filename,
            mime_type.to_string(),
            output_path,
            is_android_temp,
        ))
    }
}

#[tauri::command]
pub async fn start_video_download(
    app: tauri::AppHandle,
    url: String,
    filename: String,
    headers: Option<HashMap<String, String>>,
) -> Result<StartDownloadResponse, String> {
    let trimmed_url = url.trim().to_string();
    if !trimmed_url.starts_with("http://") && !trimmed_url.starts_with("https://") {
        return Err("无效的视频下载链接".to_string());
    }

    let safe_base = sanitize_filename(&filename);
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = TASK_COUNTER.fetch_add(1, Ordering::Relaxed);
    let task_id = format!("dl_{}_{}", now_ms, seq);

    let cancel_flag = Arc::new(AtomicBool::new(false));
    let initial_status = DownloadTaskStatus {
        task_id: task_id.clone(),
        filename: safe_base.clone(),
        url: trimmed_url.clone(),
        status: "pending".to_string(),
        progress: 0.0,
        downloaded_bytes: 0,
        total_bytes: None,
        completed_segments: 0,
        total_segments: 0,
        temp_path: None,
        saved_path: None,
        mime_type: "video/mp2t".to_string(),
        error: None,
    };

    {
        let mut map = DOWNLOAD_TASKS
            .lock()
            .map_err(|_| "下载任务锁异常".to_string())?;
        map.insert(
            task_id.clone(),
            TaskRecord {
                status: initial_status,
                cancel_flag: cancel_flag.clone(),
            },
        );
    }

    let task_id_clone = task_id.clone();
    let safe_base_clone = safe_base.clone();
    tokio::spawn(async move {
        run_video_download_task(
            app,
            task_id_clone,
            trimmed_url,
            safe_base_clone,
            headers,
            cancel_flag,
        )
        .await;
    });

    Ok(StartDownloadResponse {
        task_id,
        filename: safe_base,
    })
}

#[tauri::command]
pub fn get_download_status(task_id: String) -> Result<DownloadTaskStatus, String> {
    let map = DOWNLOAD_TASKS
        .lock()
        .map_err(|_| "下载任务锁异常".to_string())?;
    map.get(&task_id)
        .map(|r| r.status.clone())
        .ok_or_else(|| "找不到该下载任务".to_string())
}

#[tauri::command]
pub fn list_downloads() -> Result<Vec<DownloadTaskStatus>, String> {
    let map = DOWNLOAD_TASKS
        .lock()
        .map_err(|_| "下载任务锁异常".to_string())?;
    Ok(map.values().map(|r| r.status.clone()).collect())
}

#[tauri::command]
pub fn cancel_video_download(task_id: String) -> Result<bool, String> {
    let mut map = DOWNLOAD_TASKS
        .lock()
        .map_err(|_| "下载任务锁异常".to_string())?;
    if let Some(record) = map.get_mut(&task_id) {
        record.cancel_flag.store(true, Ordering::Relaxed);
        if record.status.status != "completed" {
            record.status.status = "cancelled".to_string();
        }
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub fn mark_download_saved(task_id: String, saved_path: String) -> Result<bool, String> {
    let mut map = DOWNLOAD_TASKS
        .lock()
        .map_err(|_| "下载任务锁异常".to_string())?;
    if let Some(record) = map.get_mut(&task_id) {
        record.status.status = "completed".to_string();
        record.status.progress = 100.0;
        record.status.saved_path = Some(saved_path);
        record.status.temp_path = None;
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub fn remove_download_task(task_id: String) -> Result<bool, String> {
    let mut map = DOWNLOAD_TASKS
        .lock()
        .map_err(|_| "下载任务锁异常".to_string())?;
    if let Some(record) = map.get(&task_id) {
        let s = record.status.status.as_str();
        if s == "completed" || s == "failed" || s == "cancelled" {
            map.remove(&task_id);
            return Ok(true);
        }
    }
    Ok(false)
}

#[tauri::command]
pub async fn cleanup_temp_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let cache_downloads = app
        .path()
        .cache_dir()
        .map_err(|e| format!("无法获取缓存目录: {}", e))?
        .join("downloads");
    let target = PathBuf::from(&path);
    if target.exists() {
        let canon_base = cache_downloads
            .canonicalize()
            .unwrap_or(cache_downloads);
        let canon_target = target.canonicalize().unwrap_or(target.clone());
        if canon_target.starts_with(&canon_base) {
            let _ = tokio::fs::remove_file(&canon_target).await;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn save_file_desktop(
    app: tauri::AppHandle,
    filename: String,
    base64_data: String,
    target_type: Option<String>,
) -> Result<String, String> {
    let safe_name = sanitize_filename(&filename);
    let bytes = BASE64_STANDARD
        .decode(base64_data.trim())
        .map_err(|e| format!("文件内容解码失败: {}", e))?;

    let is_pictures = target_type.as_deref() == Some("pictures");
    let base_dir = if is_pictures {
        app.path()
            .picture_dir()
            .or_else(|_| app.path().download_dir())
            .or_else(|_| app.path().app_data_dir())
    } else {
        app.path()
            .download_dir()
            .or_else(|_| app.path().app_data_dir())
    }
    .map_err(|e| format!("无法获取系统保存目录: {}", e))?;

    let dir = base_dir.join("vantv");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("无法创建保存目录: {}", e))?;

    let output_path = ensure_unique_path(&dir, &safe_name);
    tokio::fs::write(&output_path, &bytes)
        .await
        .map_err(|e| format!("写入文件失败: {}", e))?;

    Ok(output_path.to_string_lossy().to_string())
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DownloadedVideoItem {
    pub id: String,
    pub name: String,
    pub path: String,
    pub uri: String,
    pub size: u64,
    pub modified_ms: u64,
    pub mime_type: String,
}

fn desktop_downloads_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base_dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| format!("無法取得系統下載目錄: {}", e))?;
    Ok(base_dir.join("vantv"))
}

fn is_video_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "ts" | "mp4" | "mkv" | "webm" | "mov" | "m4v" | "flv" | "avi" | "3gp"
    )
}

fn guess_video_mime_by_ext(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4",
        "ts" => "video/mp2t",
        "mkv" => "video/x-matroska",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        _ => "video/*",
    }
}

#[tauri::command]
pub async fn list_downloaded_videos(
    app: tauri::AppHandle,
) -> Result<Vec<DownloadedVideoItem>, String> {
    let dir = desktop_downloads_dir(&app)?;
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let mut items = Vec::new();
    let mut entries = tokio::fs::read_dir(&dir)
        .await
        .map_err(|e| format!("讀取下載目錄失敗: {}", e))?;

    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
        if !is_video_ext(ext) {
            continue;
        }
        let meta = match entry.metadata().await {
            Ok(m) => m,
            Err(_) => continue,
        };
        let size = meta.len();
        if size == 0 {
            continue;
        }
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("video")
            .to_string();
        let path_str = path.to_string_lossy().to_string();

        items.push(DownloadedVideoItem {
            id: path_str.clone(),
            name,
            path: path_str.clone(),
            uri: path_str,
            size,
            modified_ms,
            mime_type: guess_video_mime_by_ext(ext).to_string(),
        });
    }

    items.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    Ok(items)
}

#[cfg(target_os = "windows")]
fn clean_windows_path(p: &Path) -> String {
    let s = p.to_string_lossy();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

#[cfg(not(target_os = "windows"))]
fn clean_windows_path(p: &Path) -> String {
    p.to_string_lossy().to_string()
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DesktopPlayableUrlResponse {
    pub ok: bool,
    pub url: Option<String>,
    pub mime_type: Option<String>,
    pub fallback_external: bool,
    pub error: Option<String>,
}

#[cfg(not(target_os = "android"))]
mod desktop_http {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
    use std::net::{TcpListener, TcpStream};

    struct VideoEntry {
        path: PathBuf,
        mime: String,
    }

    struct ServerState {
        port: u16,
        token: String,
        next_id: u64,
        entries: HashMap<String, VideoEntry>,
    }

    static DESKTOP_VIDEO_SERVER: Lazy<Mutex<Option<ServerState>>> =
        Lazy::new(|| Mutex::new(None));

    fn percent_decode(input: &str) -> String {
        urlencoding::decode(input)
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| input.to_string())
    }

    fn send_simple(stream: &mut TcpStream, status: u16, reason: &str) {
        let body = reason.as_bytes();
        let hdr = format!(
            "HTTP/1.1 {} {}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
            status,
            reason,
            body.len()
        );
        let _ = stream.write_all(hdr.as_bytes());
        let _ = stream.write_all(body);
        let _ = stream.flush();
    }

    fn handle_client(mut stream: TcpStream, expected_token: &str) {
        let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(15)));
        let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(15)));

        let cloned = match stream.try_clone() {
            Ok(s) => s,
            Err(_) => return,
        };
        let mut reader = BufReader::new(cloned);
        let mut request_line = String::new();
        if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
            return;
        }
        let parts: Vec<&str> = request_line.trim_end().split_whitespace().collect();
        if parts.len() < 2 {
            send_simple(&mut stream, 400, "Bad Request");
            return;
        }
        let method = parts[0].to_ascii_uppercase();
        let full_path = parts[1];

        let mut range_header: Option<String> = None;
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
                    if trimmed.is_empty() {
                        break;
                    }
                    if let Some((k, v)) = trimmed.split_once(':') {
                        if k.trim().eq_ignore_ascii_case("range") {
                            range_header = Some(v.trim().to_string());
                        }
                    }
                }
            }
        }

        if method == "OPTIONS" {
            let hdr = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(hdr.as_bytes());
            let _ = stream.flush();
            return;
        }

        let query = full_path.split_once('?').map(|x| x.1).unwrap_or("");
        let mut req_token = String::new();
        let mut req_id = String::new();
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "token" {
                    req_token = percent_decode(v);
                } else if k == "id" {
                    req_id = percent_decode(v);
                }
            }
        }

        if req_token != expected_token {
            send_simple(&mut stream, 403, "Forbidden");
            return;
        }

        let entry = {
            let guard = match DESKTOP_VIDEO_SERVER.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            guard
                .as_ref()
                .and_then(|s| s.entries.get(&req_id))
                .map(|e| (e.path.clone(), e.mime.clone()))
        };

        let (file_path, mime) = match entry {
            Some(v) => v,
            None => {
                send_simple(&mut stream, 404, "Not Found");
                return;
            }
        };

        let mut file = match std::fs::File::open(&file_path) {
            Ok(f) => f,
            Err(_) => {
                send_simple(&mut stream, 404, "File Not Found");
                return;
            }
        };
        let total_len = match file.metadata() {
            Ok(m) => m.len(),
            Err(_) => {
                send_simple(&mut stream, 404, "File Metadata Error");
                return;
            }
        };
        if total_len == 0 {
            send_simple(&mut stream, 404, "Empty File");
            return;
        }

        let mut start = 0u64;
        let mut end = total_len - 1;
        let mut partial = false;

        if let Some(rh) = range_header {
            if let Some(spec) = rh.strip_prefix("bytes=") {
                let first_spec = spec.split(',').next().unwrap_or("").trim();
                if let Some((s_str, e_str)) = first_spec.split_once('-') {
                    let s_trim = s_str.trim();
                    let e_trim = e_str.trim();
                    if s_trim.is_empty() && !e_trim.is_empty() {
                        if let Ok(suffix) = e_trim.parse::<u64>() {
                            start = total_len.saturating_sub(suffix);
                            partial = true;
                        }
                    } else if !s_trim.is_empty() {
                        if let Ok(parsed_start) = s_trim.parse::<u64>() {
                            start = parsed_start;
                            if !e_trim.is_empty() {
                                if let Ok(parsed_end) = e_trim.parse::<u64>() {
                                    end = parsed_end.min(total_len - 1);
                                }
                            }
                            partial = true;
                        }
                    }
                }
            }
        }

        if start >= total_len || start > end {
            let hdr = format!(
                "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
                total_len
            );
            let _ = stream.write_all(hdr.as_bytes());
            let _ = stream.flush();
            return;
        }

        let content_len = end - start + 1;
        let mut hdr = String::new();
        if partial {
            hdr.push_str("HTTP/1.1 206 Partial Content\r\n");
            hdr.push_str(&format!("Content-Range: bytes {}-{}/{}\r\n", start, end, total_len));
        } else {
            hdr.push_str("HTTP/1.1 200 OK\r\n");
        }
        hdr.push_str(&format!("Content-Type: {}\r\n", mime));
        hdr.push_str("Accept-Ranges: bytes\r\n");
        hdr.push_str(&format!("Content-Length: {}\r\n", content_len));
        hdr.push_str("Access-Control-Allow-Origin: *\r\n");
        hdr.push_str("Cache-Control: no-store\r\n");
        hdr.push_str("Connection: close\r\n\r\n");

        if stream.write_all(hdr.as_bytes()).is_err() {
            return;
        }
        if method == "HEAD" {
            let _ = stream.flush();
            return;
        }
        if start > 0 && file.seek(SeekFrom::Start(start)).is_err() {
            return;
        }

        let mut buf = [0u8; 64 * 1024];
        let mut remaining = content_len;
        while remaining > 0 {
            let to_read = (remaining as usize).min(buf.len());
            match file.read(&mut buf[..to_read]) {
                Ok(0) => break,
                Ok(n) => {
                    if stream.write_all(&buf[..n]).is_err() {
                        break;
                    }
                    remaining -= n as u64;
                }
                Err(_) => break,
            }
        }
        let _ = stream.flush();
    }

    pub fn register_video(path: PathBuf, mime: String) -> Result<String, String> {
        let mut guard = DESKTOP_VIDEO_SERVER
            .lock()
            .map_err(|_| "離線伺服器鎖定失敗".to_string())?;

        if guard.is_none() {
            let listener = TcpListener::bind("127.0.0.1:0")
                .map_err(|e| format!("無法啟動離線播放串流服務: {}", e))?;
            let port = listener
                .local_addr()
                .map_err(|e| format!("無法取得串流埠號: {}", e))?
                .port();
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(123456789);
            let token = format!("vtv{:x}", nanos);
            let token_clone = token.clone();

            std::thread::spawn(move || {
                for conn in listener.incoming() {
                    if let Ok(stream) = conn {
                        let t = token_clone.clone();
                        std::thread::spawn(move || handle_client(stream, &t));
                    }
                }
            });

            *guard = Some(ServerState {
                port,
                token,
                next_id: 1,
                entries: HashMap::new(),
            });
        }

        let state = guard.as_mut().unwrap();
        let id = format!("v{}", state.next_id);
        state.next_id += 1;
        if state.entries.len() > 64 {
            state.entries.clear();
        }
        state.entries.insert(id.clone(), VideoEntry { path, mime });

        Ok(format!(
            "http://127.0.0.1:{}/video?token={}&id={}",
            state.port, state.token, id
        ))
    }
}

#[tauri::command]
pub fn get_desktop_offline_video_url(
    app: tauri::AppHandle,
    path: String,
) -> Result<DesktopPlayableUrlResponse, String> {
    #[cfg(target_os = "android")]
    {
        let _ = (app, path);
        return Ok(DesktopPlayableUrlResponse {
            ok: false,
            url: None,
            mime_type: None,
            fallback_external: true,
            error: Some("Android 請使用 AndroidBridge.getPlayableOfflineUrl".to_string()),
        });
    }

    #[cfg(not(target_os = "android"))]
    {
        let dir = desktop_downloads_dir(&app)?;
        let target = PathBuf::from(path.trim());
        if !target.exists() || !target.is_file() {
            return Ok(DesktopPlayableUrlResponse {
                ok: false,
                url: None,
                mime_type: None,
                fallback_external: false,
                error: Some("影片檔案不存在".to_string()),
            });
        }
        let canon_base = dir.canonicalize().unwrap_or(dir);
        let canon_target = target.canonicalize().unwrap_or(target);
        if !canon_target.starts_with(&canon_base) {
            return Ok(DesktopPlayableUrlResponse {
                ok: false,
                url: None,
                mime_type: None,
                fallback_external: false,
                error: Some("無效的影片檔案路徑".to_string()),
            });
        }

        let ext = canon_target
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        if matches!(ext.as_str(), "mp4" | "m4v" | "webm") {
            let mime = guess_video_mime_by_ext(&ext).to_string();
            let stream_url = desktop_http::register_video(canon_target, mime.clone())?;
            return Ok(DesktopPlayableUrlResponse {
                ok: true,
                url: Some(stream_url),
                mime_type: Some(mime),
                fallback_external: false,
                error: None,
            });
        }

        Ok(DesktopPlayableUrlResponse {
            ok: false,
            url: None,
            mime_type: None,
            fallback_external: true,
            error: Some("此影片格式將使用系統播放器開啟".to_string()),
        })
    }
}

#[tauri::command]
pub fn open_downloads_folder(app: tauri::AppHandle) -> Result<String, String> {
    let dir = desktop_downloads_dir(&app)?;
    if !dir.exists() {
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("無法建立下載資料夾: {}", e))?;
    }
    let clean_dir = clean_windows_path(&dir.canonicalize().unwrap_or(dir));

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&clean_dir)
            .spawn()
            .map_err(|e| format!("無法開啟下載資料夾: {}", e))?;
        return Ok(clean_dir);
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&clean_dir)
            .spawn()
            .map_err(|e| format!("無法開啟下載資料夾: {}", e))?;
        return Ok(clean_dir);
    }

    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android"), not(target_os = "ios")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&clean_dir)
            .spawn()
            .map_err(|e| format!("無法開啟下載資料夾: {}", e))?;
        return Ok(clean_dir);
    }

    #[cfg(target_os = "android")]
    {
        Err("Android 請在系統檔案管理員查看 Download/vantv".to_string())
    }

    #[cfg(target_os = "ios")]
    {
        let _ = clean_dir;
        Err("iOS 請直接在 App 內「下載管理」檢視與播放已下載影片".to_string())
    }
}

#[tauri::command]
pub fn open_local_video(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let dir = desktop_downloads_dir(&app)?;
    let target = PathBuf::from(path.trim());
    if !target.exists() || !target.is_file() {
        return Err("影片檔案不存在".to_string());
    }
    let canon_base = dir.canonicalize().unwrap_or(dir);
    let canon_target = target.canonicalize().unwrap_or(target);
    if !canon_target.starts_with(&canon_base) {
        return Err("無效的影片檔案路徑".to_string());
    }
    let clean_target = clean_windows_path(&canon_target);

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &clean_target])
            .spawn()
            .map_err(|e| format!("無法開啟影片: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&clean_target)
            .spawn()
            .map_err(|e| format!("無法開啟影片: {}", e))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android"), not(target_os = "ios")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&clean_target)
            .spawn()
            .map_err(|e| format!("無法開啟影片: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "android")]
    {
        Err("Android 請透過 AndroidBridge.openDownloadedVideo 開啟本地影片".to_string())
    }

    #[cfg(target_os = "ios")]
    {
        let _ = clean_target;
        Err("iOS 請直接使用內建播放器觀看離線影片".to_string())
    }
}

#[tauri::command]
pub async fn delete_local_video(app: tauri::AppHandle, path: String) -> Result<bool, String> {
    let dir = desktop_downloads_dir(&app)?;
    let target = PathBuf::from(path.trim());
    if !target.exists() || !target.is_file() {
        return Ok(false);
    }
    let canon_base = dir.canonicalize().unwrap_or(dir);
    let canon_target = target.canonicalize().unwrap_or(target);
    if !canon_target.starts_with(&canon_base) {
        return Err("無效的影片檔案路徑".to_string());
    }
    tokio::fs::remove_file(&canon_target)
        .await
        .map_err(|e| format!("刪除檔案失敗: {}", e))?;
    Ok(true)
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("仅支持打开 http/https 链接".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .spawn()
            .map_err(|e| format!("无法打开链接: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("无法打开链接: {}", e))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android"), not(target_os = "ios")))]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("无法打开链接: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "android")]
    {
        Err("Android 请通过 AndroidBridge.openExternalUrl 打开外部链接".to_string())
    }

    #[cfg(target_os = "ios")]
    {
        Err("iOS 請直接使用瀏覽器開啟連結".to_string())
    }
}

static IMAGE_CACHE: Lazy<Mutex<HashMap<String, String>>> = Lazy::new(|| Mutex::new(HashMap::new()));
const MAX_IMAGE_CACHE_ENTRIES: usize = 160;
const MAX_IMAGE_BYTES: usize = 3 * 1024 * 1024;

#[tauri::command]
pub async fn fetch_image_data_url(url: String) -> Result<String, String> {
    let trimmed = url.trim().to_string();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("无效的图片链接".to_string());
    }

    if let Ok(cache) = IMAGE_CACHE.lock() {
        if let Some(cached) = cache.get(&trimmed) {
            return Ok(cached.clone());
        }
    }

    let mut headers = HashMap::new();
    headers.insert(
        "Accept".to_string(),
        "image/avif,image/webp,image/apng,image/*,*/*;q=0.8".to_string(),
    );
    if trimmed.contains("doubanio.com") || trimmed.contains("douban.com") {
        headers.insert("Referer".to_string(), "https://movie.douban.com/".to_string());
    } else if let Ok(parsed) = Url::parse(&trimmed) {
        if let Some(host) = parsed.host_str() {
            headers.insert(
                "Referer".to_string(),
                format!("{}://{}/", parsed.scheme(), host),
            );
        }
    }

    let client = build_http_client(Some(&headers), 15)?;
    let resp = client
        .get(&trimmed)
        .send()
        .await
        .map_err(|e| format!("图片请求失败: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("图片返回 HTTP {}", resp.status().as_u16()));
    }

    let content_type = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or("image/jpeg").trim().to_string())
        .unwrap_or_else(|| "image/jpeg".to_string());

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取图片内容失败: {}", e))?;

    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return Err("图片数据为空或过大".to_string());
    }

    let mime = if content_type.starts_with("image/") {
        content_type
    } else {
        "image/jpeg".to_string()
    };
    let data_url = format!("data:{};base64,{}", mime, BASE64_STANDARD.encode(&bytes));

    if let Ok(mut cache) = IMAGE_CACHE.lock() {
        if cache.len() >= MAX_IMAGE_CACHE_ENTRIES {
            cache.clear();
        }
        cache.insert(trimmed, data_url.clone());
    }

    Ok(data_url)
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes::cipher::BlockEncryptMut;
    type Aes128CbcEnc = cbc::Encryptor<aes::Aes128>;

    #[test]
    fn test_sanitize_filename() {
        assert_eq!(sanitize_filename("流浪地球: 第1集/高清?.mp4"), "流浪地球_ 第1集_高清_.mp4");
        assert_eq!(sanitize_filename("   ...  "), "vantv_video");
    }

    #[test]
    fn test_parse_master_playlist() {
        let m3u8 = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2500000\n/hd/index.m3u8\n";
        let base = Url::parse("https://cdn.example.com/videos/master.m3u8").unwrap();
        let best = parse_master_playlist(m3u8, &base).unwrap();
        assert_eq!(best, "https://cdn.example.com/hd/index.m3u8");
    }

    #[test]
    fn test_parse_media_playlist_with_key_and_map() {
        let m3u8 = r#"#EXTM3U
#EXT-X-VERSION:3
#EXT-X-MEDIA-SEQUENCE:10
#EXT-X-MAP:URI="init.mp4"
#EXT-X-KEY:METHOD=AES-128,URI="enc.key",IV=0x00000000000000000000000000000001
#EXTINF:5.0,
seg0.ts
#EXTINF:5.0,
https://other.cdn.com/seg1.ts
"#;
        let base = Url::parse("https://cdn.example.com/a/b/index.m3u8").unwrap();
        let parsed = parse_media_playlist(m3u8, &base);
        assert_eq!(parsed.init_map_url.as_deref(), Some("https://cdn.example.com/a/b/init.mp4"));
        assert_eq!(parsed.segments.len(), 2);
        assert_eq!(parsed.segments[0].sequence, 10);
        assert_eq!(parsed.segments[0].url, "https://cdn.example.com/a/b/seg0.ts");
        assert_eq!(parsed.segments[1].sequence, 11);
        assert_eq!(parsed.segments[1].url, "https://other.cdn.com/seg1.ts");
        let k = parsed.segments[0].key.as_ref().unwrap();
        assert_eq!(k.uri, "https://cdn.example.com/a/b/enc.key");
        assert_eq!(k.iv.unwrap()[15], 1);
    }

    #[test]
    fn test_aes128_cbc_roundtrip() {
        let key = [0x11u8; 16];
        let iv = [0x22u8; 16];
        let plaintext = b"hello vantv hls segment data!";
        let mut buf = vec![0u8; plaintext.len() + 16];
        buf[..plaintext.len()].copy_from_slice(plaintext);
        let ct = Aes128CbcEnc::new_from_slices(&key, &iv)
            .unwrap()
            .encrypt_padded_mut::<Pkcs7>(&mut buf, plaintext.len())
            .unwrap();
        let decrypted = decrypt_aes128_cbc(ct, &key, &iv).unwrap();
        assert_eq!(decrypted, plaintext);
    }
}
