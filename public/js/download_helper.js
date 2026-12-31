// Unified Download, Screenshot, Clipboard & External URL Helper for vantv (Android + Desktop + Web)
(function () {
    const activeDownloads = new Map();
    const META_STORAGE_KEY = 'vantv_dl_meta';
    const SAVED_META_STORAGE_KEY = 'vantv_dl_saved_meta';
    const PANEL_VISIBLE_KEY = 'vantv_dl_panel_visible';
    const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled'];

    let pollTimer = null;
    let panelVisible = false;
    let hydrationPromise = null;

    try {
        panelVisible = sessionStorage.getItem(PANEL_VISIBLE_KEY) === '1';
    } catch (_) {
        panelVisible = false;
    }

    function setPanelVisible(visible) {
        panelVisible = !!visible;
        try {
            sessionStorage.setItem(PANEL_VISIBLE_KEY, panelVisible ? '1' : '0');
        } catch (_) { /* ignore */ }
    }

    function loadTaskMetaMap() {
        try {
            const raw = sessionStorage.getItem(META_STORAGE_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (_) {
            return {};
        }
    }

    function saveTaskMeta(taskId, displayTitle, poster = '') {
        if (!taskId || !displayTitle) return;
        try {
            const map = loadTaskMetaMap();
            map[taskId] = { displayTitle, poster: poster || '' };
            const keys = Object.keys(map);
            if (keys.length > 60) {
                for (const k of keys.slice(0, keys.length - 60)) {
                    delete map[k];
                }
            }
            sessionStorage.setItem(META_STORAGE_KEY, JSON.stringify(map));
        } catch (_) { /* ignore */ }
    }

    function removeTaskMeta(taskId) {
        if (!taskId) return;
        try {
            const map = loadTaskMetaMap();
            if (Object.prototype.hasOwnProperty.call(map, taskId)) {
                delete map[taskId];
                sessionStorage.setItem(META_STORAGE_KEY, JSON.stringify(map));
            }
        } catch (_) { /* ignore */ }
    }

    function loadSavedVideoMetaMap() {
        try {
            const raw = localStorage.getItem(SAVED_META_STORAGE_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (_) {
            return {};
        }
    }

    function recordSavedVideoMeta(fileName, info) {
        if (!fileName) return;
        try {
            const map = loadSavedVideoMetaMap();
            map[fileName] = {
                title: info.title || fileName,
                poster: info.poster || '',
                savedAt: Date.now()
            };
            const keys = Object.keys(map);
            if (keys.length > 200) {
                keys.sort((a, b) => (map[a].savedAt || 0) - (map[b].savedAt || 0));
                for (const k of keys.slice(0, keys.length - 200)) {
                    delete map[k];
                }
            }
            localStorage.setItem(SAVED_META_STORAGE_KEY, JSON.stringify(map));
        } catch (_) { /* ignore */ }
    }

    function removeSavedVideoMeta(fileName) {
        if (!fileName) return;
        try {
            const map = loadSavedVideoMetaMap();
            if (Object.prototype.hasOwnProperty.call(map, fileName)) {
                delete map[fileName];
                localStorage.setItem(SAVED_META_STORAGE_KEY, JSON.stringify(map));
            }
        } catch (_) { /* ignore */ }
    }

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
            reader.onerror = () => reject(new Error('讀取檔案資料失敗'));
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
                    const folderLabel = targetType === 'pictures' ? '相簿/vantv' : '下載/vantv';
                    notifyUser(`已儲存至 ${folderLabel}/${parsed.fileName || fileName}`, 'success');
                    return { ok: true, path: parsed.path };
                }
                const err = (parsed && parsed.error) || '儲存失敗';
                notifyUser(`儲存失敗：${err}`, 'error');
                return { ok: false, error: err };
            } catch (e) {
                notifyUser(`儲存失敗：${e.message || e}`, 'error');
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
                notifyUser(`已儲存至 ${savedPath}`, 'success');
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
        notifyUser(`已觸發下載：${fileName}`, 'success');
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
            throw new Error('不支援的檔案資料格式');
        }
        return saveBase64File(base64, fileName, mimeType, targetType);
    }

    async function copyText(text, successMsg = '已複製到剪貼簿') {
        if (!text) {
            notifyUser('沒有可複製的內容', 'error');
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

        notifyUser('複製失敗，請檢查剪貼簿權限', 'error');
        return false;
    }

    async function openExternalUrl(url) {
        if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
            notifyUser('無效的外部連結', 'error');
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

    // --- Background Download Manager UI & Indicators ---

    function ensureDownloadPanel() {
        let panel = document.getElementById('vantvDownloadPanel');
        if (panel) return panel;

        panel = document.createElement('div');
        panel.id = 'vantvDownloadPanel';
        panel.style.cssText = [
            'position:fixed',
            'right:12px',
            'bottom:78px',
            'z-index:9999',
            'width:min(360px, calc(100vw - 24px))',
            'background:rgba(13,21,38,0.97)',
            'border:1px solid rgba(56,189,248,0.28)',
            'border-radius:14px',
            'box-shadow:0 12px 34px rgba(0,0,0,0.72)',
            'color:#f1f5f9',
            'font-family:system-ui,-apple-system,sans-serif',
            'overflow:hidden',
            'backdrop-filter:blur(12px)'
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
            case 'pending': return '準備中...';
            case 'fetching_playlist': return '解析影片串流...';
            case 'downloading':
                if (item.total_segments > 0) {
                    return `下載中 ${item.completed_segments}/${item.total_segments} 分片 (${formatBytes(item.downloaded_bytes)})`;
                }
                if (item.total_bytes) {
                    return `下載中 ${formatBytes(item.downloaded_bytes)} / ${formatBytes(item.total_bytes)}`;
                }
                return `下載中 ${formatBytes(item.downloaded_bytes)}`;
            case 'merging': return '正在合併影片...';
            case 'saving': return '正在轉檔並儲存至下載專區...';
            case 'completed': return item.saved_path ? `已儲存：${item.saved_path}` : '下載完成';
            case 'cancelled': return '已停止';
            case 'failed': return `失敗：${item.error || '未知錯誤'}`;
            default: return item.status;
        }
    }

    function getDownloadCounts() {
        const items = Array.from(activeDownloads.values());
        let running = 0;
        let finished = 0;
        let totalPct = 0;
        for (const item of items) {
            if (!TERMINAL_STATUSES.includes(item.status)) {
                running++;
                totalPct += Math.max(0, Math.min(100, Math.round(item.progress || 0)));
            } else {
                finished++;
            }
        }
        return {
            total: items.length,
            running,
            finished,
            avgRunningPct: running > 0 ? Math.round(totalPct / running) : 0
        };
    }

    function updateDownloadIndicators() {
        const counts = getDownloadCounts();

        // 1. Sync topbar Download Manager button badge (on index.html)
        const topbarBtn = document.getElementById('v2DownloadManagerBtn');
        const badge = document.getElementById('v2DownloadBadge');
        if (badge) {
            if (counts.running > 0) {
                badge.textContent = String(counts.running);
                badge.classList.remove('hidden');
                badge.style.background = '#2563eb';
                badge.style.color = '#ffffff';
            } else if (counts.total > 0) {
                badge.textContent = String(counts.total);
                badge.classList.remove('hidden');
                badge.style.background = '#16a34a';
                badge.style.color = '#ffffff';
            } else {
                badge.classList.add('hidden');
            }
        }
        if (topbarBtn) {
            topbarBtn.style.borderColor = counts.running > 0 ? 'rgba(56,189,248,0.65)' : '';
            topbarBtn.style.color = counts.running > 0 ? '#38bdf8' : '';
            topbarBtn.title = counts.running > 0
                ? `背景下載中 (${counts.running} 項 · ${counts.avgRunningPct}%)`
                : '下載管理（背景下載）';
        }

        // 2. Floating compact mini-pill when panel is hidden & downloads are running on pages without topbar icon (e.g. player.html)
        const existingPill = document.getElementById('vantvDownloadMiniPill');
        const shouldShowMiniPill = !panelVisible && counts.running > 0 && !topbarBtn;

        if (!shouldShowMiniPill) {
            if (existingPill) existingPill.remove();
            return;
        }

        let pill = existingPill;
        if (!pill) {
            pill = document.createElement('button');
            pill.id = 'vantvDownloadMiniPill';
            pill.type = 'button';
            pill.style.cssText = [
                'position:fixed',
                'right:12px',
                'bottom:78px',
                'z-index:9998',
                'display:inline-flex',
                'align-items:center',
                'gap:7px',
                'padding:8px 13px',
                'border-radius:999px',
                'background:rgba(15,23,42,0.95)',
                'border:1px solid rgba(56,189,248,0.55)',
                'color:#e0f2fe',
                'font-size:12px',
                'font-weight:600',
                'box-shadow:0 8px 24px rgba(0,0,0,0.55)',
                'cursor:pointer',
                'backdrop-filter:blur(10px)'
            ].join(';');
            pill.addEventListener('click', () => {
                openDownloadManager();
            });
            document.body.appendChild(pill);
        }

        pill.innerHTML = `<span style="color:#38bdf8;">⬇</span><span>背景下載 ${counts.running} · ${counts.avgRunningPct}%</span>`;
    }

    function openDownloadManager() {
        setPanelVisible(true);
        hydrateDownloadsFromRust(true);
        renderDownloadPanel();
    }

    function hideDownloadManager(withToast = false) {
        const counts = getDownloadCounts();
        setPanelVisible(false);
        renderDownloadPanel();
        if (withToast && counts.running > 0) {
            notifyUser('已切至背景繼續下載，可點頂部下載圖示查看進度', 'info');
        }
    }

    function toggleDownloadManager() {
        if (panelVisible) {
            hideDownloadManager(true);
        } else {
            openDownloadManager();
        }
    }

    async function removeFinishedTask(taskId) {
        if (!taskId) return;
        activeDownloads.delete(taskId);
        removeTaskMeta(taskId);
        const invoke = getTauriInvoke();
        if (invoke) {
            invoke('remove_download_task', { taskId }).catch(() => {});
        }
        renderDownloadPanel();
    }

    async function clearFinishedTasks() {
        const invoke = getTauriInvoke();
        const toRemove = [];
        for (const [id, task] of activeDownloads.entries()) {
            if (TERMINAL_STATUSES.includes(task.status)) {
                toRemove.push(id);
            }
        }
        for (const id of toRemove) {
            activeDownloads.delete(id);
            removeTaskMeta(id);
            if (invoke) {
                invoke('remove_download_task', { taskId: id }).catch(() => {});
            }
        }
        renderDownloadPanel();
    }

    function goToDownloadsPage() {
        setPanelVisible(false);
        renderDownloadPanel();
        if (window.VantvApp && typeof window.VantvApp.navigate === 'function') {
            window.VantvApp.navigate('downloads');
            return;
        }
        try {
            sessionStorage.setItem('activeTab', 'downloads');
        } catch (_) { /* ignore */ }
        window.location.href = 'index.html';
    }

    function getActiveTasks() {
        return Array.from(activeDownloads.values()).reverse();
    }

    function dispatchDownloadEvent(eventName, detail = {}) {
        try {
            window.dispatchEvent(new CustomEvent(eventName, { detail }));
        } catch (_) { /* ignore */ }
    }

    function renderDownloadPanel() {
        updateDownloadIndicators();

        const items = getActiveTasks();
        const counts = getDownloadCounts();
        dispatchDownloadEvent('vantv:downloads-updated', { tasks: items, counts });

        const onDownloadsPage = !!(window.VantvApp && typeof window.VantvApp.isDownloadsPage === 'function' && window.VantvApp.isDownloadsPage());
        const existingPanel = document.getElementById('vantvDownloadPanel');
        if (!panelVisible || onDownloadsPage) {
            if (existingPanel) existingPanel.remove();
            return;
        }

        const root = ensureDownloadPanel();

        const headerHtml = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-bottom:1px solid rgba(148,163,184,0.16);background:rgba(19,32,59,0.92);">
                <div style="display:flex;align-items:center;gap:7px;font-size:13px;font-weight:700;min-width:0;">
                    <span style="color:#38bdf8;">⬇</span>
                    <span style="white-space:nowrap;">下載管理</span>
                    ${counts.running > 0
                        ? `<span style="background:rgba(37,99,235,0.28);color:#93c5fd;border:1px solid rgba(56,189,248,0.35);border-radius:999px;font-size:11px;font-weight:600;padding:1px 7px;white-space:nowrap;">${counts.running} 進行中</span>`
                        : (counts.total > 0 ? `<span style="color:#94a3b8;font-size:11px;font-weight:500;">(${counts.total} 項)</span>` : '')
                    }
                </div>
                <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                    <button type="button" data-action="open-hub" title="開啟下載專區查看全部離線影片" style="background:rgba(30,41,59,0.9);border:1px solid rgba(56,189,248,0.32);color:#7dd3fc;border-radius:7px;font-size:11px;cursor:pointer;padding:3px 7px;">下載專區</button>
                    ${counts.finished > 0
                        ? `<button type="button" data-action="clear-finished" style="background:rgba(30,41,59,0.9);border:1px solid rgba(148,163,184,0.25);color:#cbd5e1;border-radius:7px;font-size:11px;cursor:pointer;padding:3px 7px;">清空</button>`
                        : ''
                    }
                    ${counts.running > 0
                        ? `<button type="button" data-action="background-hide" title="關閉視窗並在背景繼續下載" style="background:#2563eb;border:1px solid #3b82f6;color:#fff;border-radius:7px;font-size:11px;font-weight:600;cursor:pointer;padding:4px 8px;">背景下載</button>`
                        : `<button type="button" data-action="close-panel" title="關閉視窗" style="background:rgba(30,41,59,0.9);border:1px solid rgba(148,163,184,0.25);color:#e2e8f0;border-radius:7px;font-size:11px;cursor:pointer;padding:4px 8px;">關閉</button>`
                    }
                </div>
            </div>
        `;

        let bodyHtml = '';
        if (items.length === 0) {
            bodyHtml = `
                <div style="padding:20px 14px;text-align:center;color:#94a3b8;font-size:12px;line-height:1.6;">
                    <div style="color:#e2e8f0;font-weight:600;margin-bottom:4px;">目前沒有下載任務</div>
                    <div>在影片詳情點「下載劇集」或播放頁點「下載影片」即可背景下載</div>
                </div>
            `;
        } else {
            bodyHtml = `<div style="max-height:270px;overflow-y:auto;padding:9px 10px;display:flex;flex-direction:column;gap:8px;">`;
            if (counts.running > 0) {
                bodyHtml += `
                    <div style="font-size:11px;color:#93c5fd;background:rgba(37,99,235,0.14);border:1px solid rgba(56,189,248,0.22);border-radius:8px;padding:6px 9px;line-height:1.45;">
                        點右上角「背景下載」可關閉此視窗並繼續瀏覽或切頁，下載會在背景自動完成並儲存。
                    </div>
                `;
            }
            for (const item of items) {
                const pct = Math.max(0, Math.min(100, Math.round(item.progress || 0)));
                const isRunning = !TERMINAL_STATUSES.includes(item.status);
                const barColor = item.status === 'completed'
                    ? '#22c55e'
                    : (item.status === 'failed' ? '#ef4444' : (item.status === 'cancelled' ? '#64748b' : '#38bdf8'));

                bodyHtml += `
                    <div style="background:rgba(19,32,59,0.68);border:1px solid rgba(148,163,184,0.18);border-radius:10px;padding:9px 10px;">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;">
                            <div style="font-size:12px;font-weight:600;color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;" title="${escapeHtml(item.displayTitle)}">
                                ${escapeHtml(item.displayTitle)}
                            </div>
                            ${isRunning
                                ? `<button type="button" data-action="cancel" data-task-id="${escapeHtml(item.task_id)}" style="background:rgba(127,29,29,0.45);color:#fca5a5;border:1px solid rgba(239,68,68,0.45);border-radius:6px;font-size:11px;padding:2px 8px;cursor:pointer;flex-shrink:0;">停止</button>`
                                : `<button type="button" data-action="dismiss" data-task-id="${escapeHtml(item.task_id)}" style="background:rgba(30,41,59,0.9);color:#cbd5e1;border:1px solid rgba(148,163,184,0.22);border-radius:6px;font-size:11px;padding:2px 8px;cursor:pointer;flex-shrink:0;">移除</button>`
                            }
                        </div>
                        <div style="height:5px;background:rgba(51,65,85,0.85);border-radius:999px;overflow:hidden;margin-bottom:5px;">
                            <div style="height:100%;width:${pct}%;background:${barColor};transition:width 0.25s ease;"></div>
                        </div>
                        <div style="display:flex;justify-content:space-between;font-size:11px;color:#94a3b8;gap:6px;">
                            <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(statusTextOf(item))}</span>
                            <span style="flex-shrink:0;color:#e2e8f0;font-variant-numeric:tabular-nums;">${pct}%</span>
                        </div>
                    </div>
                `;
            }
            bodyHtml += `</div>`;
        }

        root.innerHTML = headerHtml + bodyHtml;

        const hubBtn = root.querySelector('[data-action="open-hub"]');
        if (hubBtn) {
            hubBtn.addEventListener('click', () => goToDownloadsPage());
        }

        const bgBtn = root.querySelector('[data-action="background-hide"]');
        if (bgBtn) {
            bgBtn.addEventListener('click', () => hideDownloadManager(true));
        }

        const closeBtn = root.querySelector('[data-action="close-panel"]');
        if (closeBtn) {
            closeBtn.addEventListener('click', () => hideDownloadManager(false));
        }

        const clearBtn = root.querySelector('[data-action="clear-finished"]');
        if (clearBtn) {
            clearBtn.addEventListener('click', () => clearFinishedTasks());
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
                removeFinishedTask(taskId);
            });
        });
    }

    async function finalizeAndroidDownload(task) {
        if (!task.temp_path || task._finalized) return;
        task._finalized = true;
        task.status = 'saving';
        renderDownloadPanel();

        // Allow WebView to paint the "saving / remuxing" status before the native bridge call
        await new Promise(resolve => setTimeout(resolve, 40));

        const tempPathToClean = task.temp_path;
        const invoke = getTauriInvoke();
        let savedSuccessfully = false;

        try {
            const raw = window.AndroidBridge.saveLocalFileToMediaStore(
                tempPathToClean,
                task.filename || 'vantv_video.ts',
                task.mime_type || 'video/mp2t',
                'downloads'
            );
            const res = JSON.parse(raw);
            if (res && res.ok) {
                savedSuccessfully = true;
                const finalName = res.fileName || task.filename;
                task.filename = finalName;
                if (res.mimeType) task.mime_type = res.mimeType;
                task.status = 'completed';
                task.progress = 100;
                task.saved_path = res.path || `Download/vantv/${finalName}`;
                task.saved_uri = res.uri || '';
                task.temp_path = null;
                recordSavedVideoMeta(finalName, {
                    title: task.displayTitle || finalName,
                    poster: task.poster || ''
                });
                if (invoke) {
                    invoke('mark_download_saved', {
                        taskId: task.task_id,
                        savedPath: task.saved_path
                    }).catch(() => {});
                }
                notifyUser(`影片已儲存至 下載專區（${finalName}）`, 'success');
                dispatchDownloadEvent('vantv:downloads-completed', { task });
            } else {
                task._finalized = false;
                task.status = 'failed';
                task.error = (res && res.error) || '移動至系統下載目錄失敗';
                notifyUser(`儲存影片失敗：${task.error}`, 'error');
            }
        } catch (e) {
            task._finalized = false;
            task.status = 'failed';
            task.error = e.message || String(e);
            notifyUser(`儲存影片失敗：${task.error}`, 'error');
        } finally {
            // Only remove cache temp file when transfer to permanent storage succeeded
            if (savedSuccessfully && invoke && tempPathToClean) {
                invoke('cleanup_temp_file', { path: tempPathToClean }).catch(() => {});
            }
            renderDownloadPanel();
        }
    }

    function applyRemoteTaskStatus(localTask, remote) {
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
            if (isAndroidNative() && remote.temp_path && !remote.saved_path && !localTask._finalized) {
                finalizeAndroidDownload(localTask);
            } else {
                const wasCompleted = localTask.status === 'completed';
                localTask.status = 'completed';
                localTask.progress = 100;
                if (!wasCompleted && !localTask._notifiedComplete) {
                    localTask._notifiedComplete = true;
                    const finalName = remote.filename || localTask.filename;
                    if (finalName) {
                        recordSavedVideoMeta(finalName, {
                            title: localTask.displayTitle || finalName,
                            poster: localTask.poster || ''
                        });
                    }
                    notifyUser(`影片已下載：${remote.saved_path || remote.filename}`, 'success');
                    dispatchDownloadEvent('vantv:downloads-completed', { task: localTask });
                }
            }
        } else if (remote.status === 'failed') {
            const wasFailed = localTask.status === 'failed';
            localTask.status = 'failed';
            if (!wasFailed) {
                notifyUser(`影片下載失敗：${remote.error || '未知錯誤'}`, 'error');
            }
        } else if (remote.status === 'cancelled') {
            localTask.status = 'cancelled';
        } else {
            localTask.status = remote.status;
        }
    }

    async function pollDownloads() {
        const invoke = getTauriInvoke();
        if (!invoke) return;

        let hasActive = false;
        for (const [taskId, localTask] of activeDownloads.entries()) {
            if (TERMINAL_STATUSES.includes(localTask.status)) {
                continue;
            }
            if (localTask.status === 'saving') {
                hasActive = true;
                continue;
            }
            hasActive = true;
            try {
                const remote = await invoke('get_download_status', { taskId });
                applyRemoteTaskStatus(localTask, remote);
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
            pollTimer = setInterval(pollDownloads, 700);
        }
    }

    async function hydrateDownloadsFromRust(force = false) {
        if (hydrationPromise && !force) return hydrationPromise;
        const invoke = getTauriInvoke();
        if (!invoke) return;

        hydrationPromise = (async () => {
            try {
                const list = await invoke('list_downloads');
                if (!Array.isArray(list)) return;

                const metaMap = loadTaskMetaMap();
                let hasRunning = false;

                for (const remote of list) {
                    if (!remote || !remote.task_id) continue;
                    let localTask = activeDownloads.get(remote.task_id);
                    const friendlyTitle = (metaMap[remote.task_id] && metaMap[remote.task_id].displayTitle)
                        || (localTask && localTask.displayTitle)
                        || remote.filename
                        || 'vantv 影片';

                    if (!localTask) {
                        localTask = {
                            task_id: remote.task_id,
                            displayTitle: friendlyTitle,
                            filename: remote.filename,
                            url: remote.url,
                            status: remote.status,
                            progress: remote.progress || 0,
                            downloaded_bytes: remote.downloaded_bytes || 0,
                            total_bytes: remote.total_bytes || null,
                            completed_segments: remote.completed_segments || 0,
                            total_segments: remote.total_segments || 0,
                            temp_path: remote.temp_path || null,
                            saved_path: remote.saved_path || null,
                            mime_type: remote.mime_type || 'video/mp2t',
                            error: remote.error || null,
                            _notifiedComplete: remote.status === 'completed' && !!remote.saved_path
                        };
                        activeDownloads.set(remote.task_id, localTask);
                    } else if (localTask.status !== 'saving') {
                        localTask.displayTitle = friendlyTitle;
                    }

                    if (localTask.status !== 'saving') {
                        if (remote.status === 'completed' && isAndroidNative() && remote.temp_path && !remote.saved_path && !localTask._finalized) {
                            finalizeAndroidDownload(localTask);
                            hasRunning = true;
                        } else {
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
                            localTask.status = remote.status;
                        }
                    }

                    if (!TERMINAL_STATUSES.includes(localTask.status)) {
                        hasRunning = true;
                    }
                }

                renderDownloadPanel();
                if (hasRunning) {
                    ensurePolling();
                }
            } catch (e) {
                console.warn('[VanTVDownload] hydrateDownloadsFromRust failed:', e);
            } finally {
                hydrationPromise = null;
            }
        })();

        return hydrationPromise;
    }

    function scheduleInitialHydration() {
        let attempts = 0;
        const maxAttempts = 10;
        const tryHydrate = () => {
            if (getTauriInvoke()) {
                hydrateDownloadsFromRust(true);
                return;
            }
            attempts++;
            if (attempts < maxAttempts) {
                setTimeout(tryHydrate, 250);
            } else {
                updateDownloadIndicators();
            }
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', tryHydrate, { once: true });
        } else {
            tryHydrate();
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
                notifyUser('已停止下載', 'info');
            } catch (e) {
                console.warn('[VanTVDownload] cancel failed:', e);
            }
        }
    }

    async function downloadVideo(videoUrl, title = 'vantv_video', episodeLabel = '', posterUrl = '') {
        if (!videoUrl || (!videoUrl.startsWith('http://') && !videoUrl.startsWith('https://'))) {
            notifyUser('目前影片連結無效，無法下載', 'error');
            return null;
        }

        const displayTitle = episodeLabel ? `${title} - ${episodeLabel}` : title;
        const baseName = episodeLabel ? `${title}_${episodeLabel}` : title;
        const invoke = getTauriInvoke();

        if (!invoke) {
            await copyText(videoUrl, '瀏覽器模式不支援直接合併下載，已複製影片連結');
            return null;
        }

        try {
            notifyUser(`已加入下載：${displayTitle}（可點「背景下載」關閉視窗繼續下載）`, 'info');
            const res = await invoke('start_video_download', {
                url: videoUrl,
                filename: baseName,
                headers: null
            });

            saveTaskMeta(res.task_id, displayTitle, posterUrl || '');
            activeDownloads.set(res.task_id, {
                task_id: res.task_id,
                displayTitle,
                poster: posterUrl || '',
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

            setPanelVisible(true);
            renderDownloadPanel();
            ensurePolling();
            return res.task_id;
        } catch (e) {
            const msg = typeof e === 'string' ? e : (e && e.message ? e.message : String(e));
            notifyUser(`啟動下載失敗：${msg}`, 'error');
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
                .catch(err => notifyUser(`下載失敗：${err.message || err}`, 'error'));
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

    async function listDownloadedVideos() {
        const metaMap = loadSavedVideoMetaMap();
        const enrich = (rawItems) => (rawItems || []).map(item => {
            const name = item.name || 'vantv_video';
            const meta = metaMap[name] || {};
            const extMatch = name.match(/\.([a-z0-9]+)$/i);
            const ext = extMatch ? extMatch[1].toUpperCase() : 'VIDEO';
            const cleanBase = name.replace(/\.[^.]+$/, '');
            return {
                id: item.id || item.uri || item.path || name,
                name,
                displayTitle: meta.title || cleanBase,
                poster: meta.poster || '',
                path: item.path || name,
                uri: item.uri || item.path || '',
                size: Number(item.size || 0),
                modifiedMs: Number(item.modifiedMs || item.modified_ms || meta.savedAt || 0),
                mimeType: item.mimeType || item.mime_type || 'video/*',
                ext
            };
        });

        if (isAndroidNative() && typeof window.AndroidBridge.listDownloadedVideos === 'function') {
            try {
                const parsed = JSON.parse(window.AndroidBridge.listDownloadedVideos());
                if (parsed && parsed.ok) {
                    return {
                        ok: true,
                        storageLabel: '手機儲存空間 / Download / vantv',
                        items: enrich(parsed.items)
                    };
                }
                return {
                    ok: false,
                    storageLabel: '手機儲存空間 / Download / vantv',
                    error: (parsed && parsed.error) || '無法讀取已下載影片',
                    items: []
                };
            } catch (e) {
                return {
                    ok: false,
                    storageLabel: '手機儲存空間 / Download / vantv',
                    error: e.message || String(e),
                    items: []
                };
            }
        }

        const invoke = getTauriInvoke();
        if (invoke) {
            try {
                const list = await invoke('list_downloaded_videos');
                return {
                    ok: true,
                    storageLabel: '本機 下載 / vantv 資料夾',
                    items: enrich(list)
                };
            } catch (e) {
                return {
                    ok: false,
                    storageLabel: '本機 下載 / vantv 資料夾',
                    error: typeof e === 'string' ? e : (e.message || String(e)),
                    items: []
                };
            }
        }

        return {
            ok: false,
            unsupported: true,
            storageLabel: '僅 App 版支援本機離線影片管理',
            items: []
        };
    }

    async function openDownloadedVideo(uriOrPath, mimeType = 'video/*') {
        if (!uriOrPath) {
            notifyUser('找不到影片檔案路徑', 'error');
            return false;
        }
        if (isAndroidNative() && typeof window.AndroidBridge.openDownloadedVideo === 'function') {
            try {
                const parsed = JSON.parse(window.AndroidBridge.openDownloadedVideo(uriOrPath, mimeType || 'video/*'));
                if (parsed && parsed.ok) return true;
                notifyUser(`無法開啟影片：${(parsed && parsed.error) || '請確認手機已安裝影片播放器'}`, 'error');
                return false;
            } catch (e) {
                notifyUser(`無法開啟影片：${e.message || e}`, 'error');
                return false;
            }
        }

        const invoke = getTauriInvoke();
        if (invoke) {
            try {
                await invoke('open_local_video', { path: uriOrPath });
                return true;
            } catch (e) {
                const msg = typeof e === 'string' ? e : (e.message || String(e));
                notifyUser(`無法開啟影片：${msg}`, 'error');
                return false;
            }
        }

        notifyUser('請在手機 App 版中播放離線影片', 'info');
        return false;
    }

    async function deleteDownloadedVideo(uriOrPath, fileName = '') {
        if (!uriOrPath) return false;
        if (isAndroidNative() && typeof window.AndroidBridge.deleteDownloadedVideo === 'function') {
            try {
                const parsed = JSON.parse(window.AndroidBridge.deleteDownloadedVideo(uriOrPath));
                if (parsed && parsed.ok) {
                    if (fileName) removeSavedVideoMeta(fileName);
                    notifyUser('已刪除離線影片', 'success');
                    return true;
                }
                notifyUser(`刪除失敗：${(parsed && parsed.error) || '無法刪除檔案'}`, 'error');
                return false;
            } catch (e) {
                notifyUser(`刪除失敗：${e.message || e}`, 'error');
                return false;
            }
        }

        const invoke = getTauriInvoke();
        if (invoke) {
            try {
                const ok = await invoke('delete_local_video', { path: uriOrPath });
                if (ok) {
                    if (fileName) removeSavedVideoMeta(fileName);
                    notifyUser('已刪除離線影片', 'success');
                    return true;
                }
                notifyUser('檔案已不存在', 'info');
                return false;
            } catch (e) {
                const msg = typeof e === 'string' ? e : (e.message || String(e));
                notifyUser(`刪除失敗：${msg}`, 'error');
                return false;
            }
        }

        return false;
    }

    async function getPlayableOfflineUrl(uriOrPath, mimeType = 'video/mp4', fileName = '') {
        if (!uriOrPath) {
            return { ok: false, error: '無效的影片路徑' };
        }
        if (isAndroidNative() && typeof window.AndroidBridge.getPlayableOfflineUrl === 'function') {
            try {
                const parsed = JSON.parse(window.AndroidBridge.getPlayableOfflineUrl(uriOrPath, mimeType || 'video/mp4', fileName || ''));
                if (parsed && parsed.ok && parsed.url) {
                    return parsed;
                }
                return { ok: false, error: (parsed && parsed.error) || '無法準備離線播放' };
            } catch (e) {
                return { ok: false, error: e.message || String(e) };
            }
        }
        const invoke = getTauriInvoke();
        if (invoke) {
            try {
                const res = await invoke('get_desktop_offline_video_url', { path: uriOrPath });
                if (res && res.ok && res.url) {
                    return {
                        ok: true,
                        url: res.url,
                        mimeType: res.mime_type || mimeType || 'video/mp4'
                    };
                }
                return {
                    ok: false,
                    fallbackExternal: !!(res && res.fallback_external),
                    error: (res && res.error) || '將以系統預設播放器開啟'
                };
            } catch (e) {
                console.warn('[VanTVDownload] get_desktop_offline_video_url failed:', e);
            }
        }
        return { ok: false, fallbackExternal: true, error: '目前平台將以系統播放器開啟' };
    }

    async function openDownloadsFolder() {
        if (isAndroidNative()) {
            notifyUser('檔案已儲存在手機「下載 / vantv」資料夾，或可直接在下載專區播放', 'info');
            return false;
        }
        const invoke = getTauriInvoke();
        if (invoke) {
            try {
                await invoke('open_downloads_folder');
                return true;
            } catch (e) {
                const msg = typeof e === 'string' ? e : (e && e.message ? e.message : String(e));
                notifyUser(`無法開啟資料夾：${msg}`, 'error');
                return false;
            }
        }
        notifyUser('僅電腦版 App 支援一鍵開啟本機資料夾', 'info');
        return false;
    }

    function setScreenOrientation(mode = 'auto') {
        if (isAndroidNative() && typeof window.AndroidBridge.setScreenOrientation === 'function') {
            try {
                return !!window.AndroidBridge.setScreenOrientation(mode);
            } catch (_) {
                return false;
            }
        }
        try {
            if (screen.orientation && typeof screen.orientation.lock === 'function') {
                if (mode === 'landscape') {
                    screen.orientation.lock('landscape').catch(() => {});
                } else if (typeof screen.orientation.unlock === 'function') {
                    screen.orientation.unlock();
                }
            }
        } catch (_) { /* ignore */ }
        return false;
    }

    scheduleInitialHydration();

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
        openDownloadManager,
        hideDownloadManager,
        toggleDownloadManager,
        goToDownloadsPage,
        hydrateDownloadsFromRust,
        getActiveTasks,
        getDownloadCounts,
        formatBytes,
        statusTextOf,
        removeFinishedTask,
        clearFinishedTasks,
        listDownloadedVideos,
        getPlayableOfflineUrl,
        openDownloadsFolder,
        setScreenOrientation,
        openDownloadedVideo,
        deleteDownloadedVideo,
        loadImageFallback
    };
})();
