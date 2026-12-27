// Unified Download, Screenshot, Clipboard & External URL Helper for vantv (Android + Desktop + Web)
(function () {
    const activeDownloads = new Map();
    let pollTimer = null;
    let panelExpanded = true;

    function getTauriInvoke() {
        if (typeof window === 'undefined') return null;
        if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function') {
            return window.__TAURI_INTERNALS__.invoke;
        }
        if (window.__TAURI__) {
            if (window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function') {
                return window.__TAURI__.core.invoke;
            }
            if (typeof window.__TAURI__.invoke === 'function') {
                return window.__TAURI__.invoke;
            }
        }
        return null;
    }

    function isAndroidNative() {
        try {
            return typeof window.AndroidBridge !== 'undefined' &&
                window.AndroidBridge !== null &&
                typeof window.AndroidBridge.isAvailable === 'function' &&
                window.AndroidBridge.isAvailable();
        } catch (e) {
            return false;
        }
    }

    function notifyUser(message, type = 'info') {
        if (typeof showToast === 'function') {
            showToast(message, type);
        } else {
            console.log(`[vantv][${type}] ${message}`);
        }
    }

    function uint8ToBase64(bytes) {
        let binary = '';
        const chunkSize = 0x8000;
        for (let i = 0; i < bytes.length; i += chunkSize) {
            const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
            binary += String.fromCharCode.apply(null, sub);
        }
        return btoa(binary);
    }

    function stringToBase64(str) {
        const bytes = new TextEncoder().encode(str);
        return uint8ToBase64(bytes);
    }

    function blobToBase64(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => {
                const res = String(reader.result || '');
                const idx = res.indexOf(',');
                resolve(idx >= 0 ? res.slice(idx + 1) : res);
            };
            reader.onerror = () => reject(new Error('读取二进制数据失败'));
            reader.readAsDataURL(blob);
        });
    }

    function formatBytes(bytes) {
        if (!bytes || bytes <= 0) return '0 B';
        const units = ['B', 'KB', 'MB', 'GB'];
        let val = bytes;
        let u = 0;
        while (val >= 1024 && u < units.length - 1) {
            val /= 1024;
            u++;
        }
        return `${val.toFixed(u === 0 ? 0 : 1)} ${units[u]}`;
    }

    function browserDownloadBlob(blob, fileName) {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        a.dataset.vantvBypass = '1';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            try {
                document.body.removeChild(a);
                window.URL.revokeObjectURL(url);
            } catch (_) { /* ignore */ }
        }, 1500);
    }

    async function saveBase64File(base64Data, fileName, mimeType = 'application/octet-stream', targetType = 'downloads') {
        const cleanBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;

        if (isAndroidNative()) {
            try {
                const rawResult = window.AndroidBridge.saveBase64File(cleanBase64, fileName, mimeType, targetType);
                const parsed = JSON.parse(rawResult);
                if (parsed && parsed.ok) {
                    const folderLabel = targetType === 'pictures' ? '相册/vantv' : '下载/vantv';
                    notifyUser(`已保存到 ${folderLabel}/${parsed.fileName || fileName}`, 'success');
                    return { ok: true, path: parsed.path };
                }
                const err = (parsed && parsed.error) || '保存失败';
                notifyUser(`保存失败: ${err}`, 'error');
                return { ok: false, error: err };
            } catch (e) {
                notifyUser(`保存失败: ${e.message || e}`, 'error');
                return { ok: false, error: String(e) };
            }
        }

        const invoke = getTauriInvoke();
        if (invoke) {
            try {
                const savedPath = await invoke('save_file_desktop', {
                    filename: fileName,
                    base64Data: cleanBase64,
                    targetType
                });
                notifyUser(`已保存到 ${savedPath}`, 'success');
                return { ok: true, path: savedPath };
            } catch (e) {
                console.warn('[VanTVDownload] save_file_desktop failed, falling back to browser download:', e);
            }
        }

        // Browser fallback
        const binary = atob(cleanBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        browserDownloadBlob(new Blob([bytes], { type: mimeType }), fileName);
        notifyUser(`已触发下载: ${fileName}`, 'success');
        return { ok: true };
    }

    async function saveTextFile(content, fileName, mimeType = 'application/json;charset=utf-8') {
        const base64 = stringToBase64(content);
        return saveBase64File(base64, fileName, mimeType, 'downloads');
    }

    async function saveDataUrlOrBlob(input, fileName, mimeType = 'image/png', targetType = 'downloads') {
        let base64;
        if (typeof input === 'string') {
            base64 = input.includes(',') ? input.split(',')[1] : input;
        } else if (input instanceof Blob) {
            base64 = await blobToBase64(input);
        } else {
            throw new Error('不支持的文件数据格式');
        }
        return saveBase64File(base64, fileName, mimeType, targetType);
    }

    async function copyText(text, successMsg = '已复制到剪贴板') {
        if (!text) {
            notifyUser('没有可复制的内容', 'error');
            return false;
        }

        if (isAndroidNative() && typeof window.AndroidBridge.copyToClipboard === 'function') {
            try {
                if (window.AndroidBridge.copyToClipboard(text)) {
                    notifyUser(successMsg, 'success');
                    return true;
                }
            } catch (e) {
                console.warn('[VanTVDownload] AndroidBridge.copyToClipboard failed:', e);
            }
        }

        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(text);
                notifyUser(successMsg, 'success');
                return true;
            } catch (e) {
                console.warn('[VanTVDownload] navigator.clipboard.writeText failed, trying textarea fallback:', e);
            }
        }

        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.top = '-9999px';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            if (ok) {
                notifyUser(successMsg, 'success');
                return true;
            }
        } catch (e) {
            console.error('[VanTVDownload] execCommand copy failed:', e);
        }

        notifyUser('复制失败，请检查剪贴板权限', 'error');
        return false;
    }

    async function openExternalUrl(url) {
        if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
            notifyUser('无效的外部链接', 'error');
            return false;
        }

        if (isAndroidNative() && typeof window.AndroidBridge.openExternalUrl === 'function') {
            try {
                if (window.AndroidBridge.openExternalUrl(url)) {
                    return true;
                }
            } catch (e) {
                console.warn('[VanTVDownload] AndroidBridge.openExternalUrl failed:', e);
            }
        }

        const invoke = getTauriInvoke();
        if (invoke) {
            try {
                await invoke('open_external_url', { url });
                return true;
            } catch (e) {
                console.warn('[VanTVDownload] open_external_url command failed:', e);
            }
        }

        window.open(url, '_blank', 'noopener,noreferrer');
        return true;
    }

    // --- Floating Download Manager UI ---

    function ensureDownloadPanel() {
        let panel = document.getElementById('vantvDownloadPanel');
        if (panel) return panel;

        panel = document.createElement('div');
        panel.id = 'vantvDownloadPanel';
        panel.style.cssText = [
            'position:fixed',
            'right:12px',
            'bottom:76px',
            'z-index:9999',
            'width:min(340px, calc(100vw - 24px))',
            'background:rgba(18,18,22,0.96)',
            'border:1px solid #333',
            'border-radius:12px',
            'box-shadow:0 8px 28px rgba(0,0,0,0.65)',
            'color:#fff',
            'font-family:system-ui,-apple-system,sans-serif',
            'overflow:hidden',
            'backdrop-filter:blur(8px)'
        ].join(';');

        document.body.appendChild(panel);
        return panel;
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function statusTextOf(item) {
        switch (item.status) {
            case 'pending': return '准备中...';
            case 'fetching_playlist': return '解析视频流...';
            case 'downloading':
                if (item.total_segments > 0) {
                    return `下载中 ${item.completed_segments}/${item.total_segments} 分片 (${formatBytes(item.downloaded_bytes)})`;
                }
                if (item.total_bytes) {
                    return `下载中 ${formatBytes(item.downloaded_bytes)} / ${formatBytes(item.total_bytes)}`;
                }
                return `下载中 ${formatBytes(item.downloaded_bytes)}`;
            case 'merging': return '正在合并视频...';
            case 'saving': return '正在保存到系统下载目录...';
            case 'completed': return item.saved_path ? `已保存: ${item.saved_path}` : '下载完成';
            case 'cancelled': return '已取消';
            case 'failed': return `失败: ${item.error || '未知错误'}`;
            default: return item.status;
        }
    }

    function renderDownloadPanel() {
        const panel = document.getElementById('vantvDownloadPanel');
        if (activeDownloads.size === 0) {
            if (panel) panel.remove();
            return;
        }

        const root = ensureDownloadPanel();
        const items = Array.from(activeDownloads.values()).reverse();
        const runningCount = items.filter(i => !['completed', 'failed', 'cancelled'].includes(i.status)).length;

        const headerHtml = `
            <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:${panelExpanded ? '1px solid #2b2b33' : 'none'};background:#191920;">
                <div style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;cursor:pointer;" data-action="toggle-panel">
                    <span style="color:#00ccff;">⬇</span>
                    <span>下载任务 (${runningCount > 0 ? `${runningCount} 进行中` : `${items.length} 项`})</span>
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                    <button type="button" data-action="toggle-panel" style="background:none;border:none;color:#aaa;font-size:12px;cursor:pointer;padding:2px 6px;">
                        ${panelExpanded ? '收起' : '展开'}
                    </button>
                    ${runningCount === 0 ? `<button type="button" data-action="clear-finished" style="background:none;border:none;color:#888;font-size:12px;cursor:pointer;padding:2px 6px;">清空</button>` : ''}
                </div>
            </div>
        `;

        let bodyHtml = '';
        if (panelExpanded) {
            bodyHtml = `<div style="max-height:240px;overflow-y:auto;padding:8px 10px;display:flex;flex-direction:column;gap:8px;">`;
            for (const item of items) {
                const pct = Math.max(0, Math.min(100, Math.round(item.progress || 0)));
                const isRunning = !['completed', 'failed', 'cancelled'].includes(item.status);
                const barColor = item.status === 'completed'
                    ? '#22c55e'
                    : (item.status === 'failed' ? '#ef4444' : (item.status === 'cancelled' ? '#6b7280' : '#00ccff'));

                bodyHtml += `
                    <div style="background:#202028;border:1px solid #2e2e38;border-radius:8px;padding:8px 10px;">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">
                            <div style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;" title="${escapeHtml(item.displayTitle)}">
                                ${escapeHtml(item.displayTitle)}
                            </div>
                            ${isRunning
                                ? `<button type="button" data-action="cancel" data-task-id="${escapeHtml(item.task_id)}" style="background:#3a2024;color:#f87171;border:1px solid #5c2a30;border-radius:6px;font-size:11px;padding:2px 7px;cursor:pointer;flex-shrink:0;">取消</button>`
                                : `<button type="button" data-action="dismiss" data-task-id="${escapeHtml(item.task_id)}" style="background:#2b2b35;color:#aaa;border:none;border-radius:6px;font-size:11px;padding:2px 7px;cursor:pointer;flex-shrink:0;">关闭</button>`
                            }
                        </div>
                        <div style="height:5px;background:#333;border-radius:999px;overflow:hidden;margin-bottom:4px;">
                            <div style="height:100%;width:${pct}%;background:${barColor};transition:width 0.25s ease;"></div>
                        </div>
                        <div style="display:flex;justify-content:space-between;font-size:11px;color:#aaa;gap:6px;">
                            <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(statusTextOf(item))}</span>
                            <span style="flex-shrink:0;color:#ddd;">${pct}%</span>
                        </div>
                    </div>
                `;
            }
            bodyHtml += `</div>`;
        }

        root.innerHTML = headerHtml + bodyHtml;

        root.querySelectorAll('[data-action="toggle-panel"]').forEach(el => {
            el.addEventListener('click', () => {
                panelExpanded = !panelExpanded;
                renderDownloadPanel();
            });
        });

        const clearBtn = root.querySelector('[data-action="clear-finished"]');
        if (clearBtn) {
            clearBtn.addEventListener('click', () => {
                for (const [id, task] of activeDownloads.entries()) {
                    if (['completed', 'failed', 'cancelled'].includes(task.status)) {
                        activeDownloads.delete(id);
                    }
                }
                renderDownloadPanel();
            });
        }

        root.querySelectorAll('[data-action="cancel"]').forEach(btn => {
            btn.addEventListener('click', () => {
                const taskId = btn.getAttribute('data-task-id');
                cancelVideoDownload(taskId);
            });
        });

        root.querySelectorAll('[data-action="dismiss"]').forEach(btn => {
            btn.addEventListener('click', () => {
                const taskId = btn.getAttribute('data-task-id');
                activeDownloads.delete(taskId);
                renderDownloadPanel();
            });
        });
    }

    async function finalizeAndroidDownload(task) {
        if (!task.temp_path || task._finalized) return;
        task._finalized = true;
        task.status = 'saving';
        renderDownloadPanel();

        try {
            const raw = window.AndroidBridge.saveLocalFileToMediaStore(
                task.temp_path,
                task.filename || 'vantv_video.ts',
                task.mime_type || 'video/mp2t',
                'downloads'
            );
            const res = JSON.parse(raw);
            if (res && res.ok) {
                task.status = 'completed';
                task.progress = 100;
                task.saved_path = res.path || `Download/vantv/${task.filename}`;
                notifyUser(`视频已保存到 下载/vantv/${res.fileName || task.filename}`, 'success');
            } else {
                task.status = 'failed';
                task.error = (res && res.error) || '移动到系统下载目录失败';
                notifyUser(`保存视频失败: ${task.error}`, 'error');
            }
        } catch (e) {
            task.status = 'failed';
            task.error = e.message || String(e);
            notifyUser(`保存视频失败: ${task.error}`, 'error');
        } finally {
            const invoke = getTauriInvoke();
            if (invoke && task.temp_path) {
                invoke('cleanup_temp_file', { path: task.temp_path }).catch(() => {});
            }
            renderDownloadPanel();
        }
    }

    async function pollDownloads() {
        const invoke = getTauriInvoke();
        if (!invoke) return;

        let hasActive = false;
        for (const [taskId, localTask] of activeDownloads.entries()) {
            if (['completed', 'failed', 'cancelled', 'saving'].includes(localTask.status)) {
                continue;
            }
            hasActive = true;
            try {
                const remote = await invoke('get_download_status', { taskId });
                localTask.filename = remote.filename || localTask.filename;
                localTask.progress = remote.progress;
                localTask.downloaded_bytes = remote.downloaded_bytes;
                localTask.total_bytes = remote.total_bytes;
                localTask.completed_segments = remote.completed_segments;
                localTask.total_segments = remote.total_segments;
                localTask.temp_path = remote.temp_path;
                localTask.saved_path = remote.saved_path;
                localTask.mime_type = remote.mime_type;
                localTask.error = remote.error;

                if (remote.status === 'completed') {
                    if (isAndroidNative() && remote.temp_path) {
                        finalizeAndroidDownload(localTask);
                    } else {
                        localTask.status = 'completed';
                        localTask.progress = 100;
                        notifyUser(`视频已下载: ${remote.saved_path || remote.filename}`, 'success');
                    }
                } else if (remote.status === 'failed') {
                    localTask.status = 'failed';
                    notifyUser(`视频下载失败: ${remote.error || '未知错误'}`, 'error');
                } else if (remote.status === 'cancelled') {
                    localTask.status = 'cancelled';
                } else {
                    localTask.status = remote.status;
                }
            } catch (e) {
                console.warn('[VanTVDownload] poll error for', taskId, e);
            }
        }

        renderDownloadPanel();

        if (!hasActive && pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
    }

    function ensurePolling() {
        if (!pollTimer) {
            pollTimer = setInterval(pollDownloads, 600);
        }
    }

    async function cancelVideoDownload(taskId) {
        if (!taskId) return;
        const invoke = getTauriInvoke();
        const task = activeDownloads.get(taskId);
        if (task) {
            task.status = 'cancelled';
            renderDownloadPanel();
        }
        if (invoke) {
            try {
                await invoke('cancel_video_download', { taskId });
                notifyUser('已取消下载', 'info');
            } catch (e) {
                console.warn('[VanTVDownload] cancel failed:', e);
            }
        }
    }

    async function downloadVideo(videoUrl, title = 'vantv_video', episodeLabel = '') {
        if (!videoUrl || (!videoUrl.startsWith('http://') && !videoUrl.startsWith('https://'))) {
            notifyUser('当前视频链接无效，无法下载', 'error');
            return null;
        }

        const displayTitle = episodeLabel ? `${title} - ${episodeLabel}` : title;
        const baseName = episodeLabel ? `${title}_${episodeLabel}` : title;
        const invoke = getTauriInvoke();

        if (!invoke) {
            // Pure web fallback: copy link and inform user
            await copyText(videoUrl, '浏览器模式不支持直接合并下载，已复制视频链接');
            return null;
        }

        try {
            notifyUser(`开始下载: ${displayTitle}`, 'info');
            const res = await invoke('start_video_download', {
                url: videoUrl,
                filename: baseName,
                headers: null
            });

            activeDownloads.set(res.task_id, {
                task_id: res.task_id,
                displayTitle,
                filename: res.filename,
                url: videoUrl,
                status: 'pending',
                progress: 0,
                downloaded_bytes: 0,
                total_bytes: null,
                completed_segments: 0,
                total_segments: 0,
                temp_path: null,
                saved_path: null,
                mime_type: 'video/mp2t',
                error: null
            });

            panelExpanded = true;
            renderDownloadPanel();
            ensurePolling();
            return res.task_id;
        } catch (e) {
            const msg = typeof e === 'string' ? e : (e && e.message ? e.message : String(e));
            notifyUser(`启动下载失败: ${msg}`, 'error');
            return null;
        }
    }

    // Intercept any remaining <a download href="blob:...|data:..."> clicks on Android WebView
    document.addEventListener('click', function (e) {
        if (!isAndroidNative()) return;
        const anchor = e.target && e.target.closest ? e.target.closest('a[download]') : null;
        if (!anchor || anchor.dataset.vantvBypass === '1') return;

        const href = anchor.getAttribute('href') || '';
        if (!href.startsWith('blob:') && !href.startsWith('data:')) return;

        e.preventDefault();
        e.stopPropagation();

        const fileName = anchor.getAttribute('download') || 'vantv_download';
        const isImage = /\.(png|jpe?g|webp|gif)$/i.test(fileName) || href.startsWith('data:image/');
        const targetType = isImage ? 'pictures' : 'downloads';

        if (href.startsWith('data:')) {
            const mimeMatch = href.match(/^data:([^;]+);/);
            const mimeType = mimeMatch ? mimeMatch[1] : (isImage ? 'image/png' : 'application/octet-stream');
            saveDataUrlOrBlob(href, fileName, mimeType, targetType);
        } else {
            fetch(href)
                .then(r => r.blob())
                .then(blob => saveDataUrlOrBlob(blob, fileName, blob.type || (isImage ? 'image/png' : 'application/octet-stream'), targetType))
                .catch(err => notifyUser(`下载失败: ${err.message || err}`, 'error'));
        }
    }, true);

    const imageFallbackCache = new Map();

    async function loadImageFallback(imgEl, originalUrl, fallbackAsset = 'image/nomedia.png') {
        if (!imgEl || imgEl.dataset.vantvImgRetried === '1') {
            if (imgEl && imgEl.src !== fallbackAsset) {
                imgEl.onerror = null;
                imgEl.src = fallbackAsset;
                imgEl.classList.add('object-contain');
            }
            return;
        }
        imgEl.dataset.vantvImgRetried = '1';

        const targetUrl = (originalUrl || imgEl.dataset.originalSrc || '').trim();
        const invoke = getTauriInvoke();
        if (!invoke || !targetUrl || (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://'))) {
            imgEl.onerror = null;
            imgEl.src = fallbackAsset;
            imgEl.classList.add('object-contain');
            return;
        }

        try {
            let promise = imageFallbackCache.get(targetUrl);
            if (!promise) {
                if (imageFallbackCache.size > 200) {
                    imageFallbackCache.clear();
                }
                promise = invoke('fetch_image_data_url', { url: targetUrl });
                imageFallbackCache.set(targetUrl, promise);
            }
            const dataUrl = await promise;
            if (dataUrl && typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
                imgEl.onerror = () => {
                    imgEl.onerror = null;
                    imgEl.src = fallbackAsset;
                    imgEl.classList.add('object-contain');
                };
                imgEl.src = dataUrl;
                return;
            }
        } catch (err) {
            imageFallbackCache.delete(targetUrl);
            console.warn('[VanTVDownload] Rust image fallback failed:', targetUrl, err);
        }

        imgEl.onerror = null;
        imgEl.src = fallbackAsset;
        imgEl.classList.add('object-contain');
    }

    window.VanTVDownload = {
        isAndroidNative,
        getTauriInvoke,
        saveTextFile,
        saveBase64File,
        saveDataUrlOrBlob,
        copyText,
        openExternalUrl,
        downloadVideo,
        cancelVideoDownload,
        loadImageFallback
    };
})();
