// 全域變數與片源清單自動清理遷移（v2.0.5）
const DEFAULT_SELECTED_APIS = ['dyttzy', 'guangsu', 'hongniu', 'jisu', 'baidu', 'wujin', 'hhzy', 'mdzy', 'bfzy', 'lzi', 'zy360', 'ffzy', 'zuid', 'ikun', 'ruyi'];
let selectedAPIs = (function initSelectedAPIs() {
    let list;
    try {
        const raw = localStorage.getItem('selectedAPIs');
        list = raw ? JSON.parse(raw) : [...DEFAULT_SELECTED_APIS];
    } catch (_) {
        list = [...DEFAULT_SELECTED_APIS];
    }
    if (!Array.isArray(list)) list = [...DEFAULT_SELECTED_APIS];

    // Prune any removed/dead built-in IDs while preserving custom_* sources
    if (typeof API_SITES !== 'undefined') {
        list = list.filter(id => (typeof id === 'string') && (id.startsWith('custom_') || Object.prototype.hasOwnProperty.call(API_SITES, id)));
    }

    // One-time v2.0.5 upgrade migration: automatically enable newly added verified sources
    try {
        if (localStorage.getItem('vantv_sources_v205') !== '1') {
            ['lzi', 'guangsu', 'hongniu', 'hhzy', 'wujin', 'mdzy', 'dyttzy'].forEach(id => {
                if (typeof API_SITES !== 'undefined' && API_SITES[id] && !list.includes(id)) {
                    list.push(id);
                }
            });
            localStorage.setItem('vantv_sources_v205', '1');
            localStorage.setItem('selectedAPIs', JSON.stringify(list));
        }
    } catch (_) { /* ignore */ }

    // 一次性修復：舊版首次啟動只啟用 3 個站。僅處理仍停在該舊預設的使用者
    try {
        if (localStorage.getItem('vantv_sources_fix_defaults') !== '1') {
            if (list.length === 3 && ['bfzy', 'dyttzy', 'ruyi'].every(id => list.includes(id))) {
                list = [...DEFAULT_SELECTED_APIS];
                localStorage.setItem('selectedAPIs', JSON.stringify(list));
            }
            localStorage.setItem('vantv_sources_fix_defaults', '1');
        }
    } catch (_) { /* ignore */ }

    if (list.length === 0) {
        list = [...DEFAULT_SELECTED_APIS];
        try { localStorage.setItem('selectedAPIs', JSON.stringify(list)); } catch (_) {}
    }
    return list;
})();

let customAPIs = JSON.parse(localStorage.getItem('customAPIs') || '[]'); // 儲存自訂 API 清單

// 目前播放的集數索引
let currentEpisodeIndex = 0;
// 目前影片的所有集數
let currentEpisodes = [];
// 目前影片的標題
let currentVideoTitle = '';
// 集數倒序狀態
let episodesReversed = false;
