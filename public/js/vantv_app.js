// VANTV 2.0 Application Router & Views (Traditional Chinese, Netflix-grade UI, Real Data Only)
(function () {
    const itemRegistry = new Map();
    const sourceGroups = new Map(); // 片源項目 id -> 同片的所有片源
    let currentRoute = { page: 'home', param: '', query: {} };
    let heroItems = [];
    let heroIndex = 0;
    let heroTimer = null;
    let searchDebounceTimer = null;

    // View States
    const homeState = {
        loaded: false,
        animeTab: 'anime_movie', // anime_movie | anime_series | latest | hot
        rankingType: 'all', // all | movie | series | anime | documentary | variety
        rankingTab: 'weekly_hot', // weekly_hot | top_rated
        rankingSeq: 0,
        vodPool: [],
        moviePool: [],
        seriesPool: [],
        animePool: [],
        docPool: []
    };

    const moviesState = {
        items: [],
        page: 1,
        country: '',
        year: '',
        genre: '',
        minRating: '',
        actor: '',
        director: '',
        sort: 'published_at',
        loading: false
    };

    const seriesState = {
        items: [],
        page: 1,
        start: 0,
        recentStart: 0,
        recentDone: false,
        allStart: 0,
        allDone: false,
        seq: 0,
        platform: '', // '' | netflix | iqiyi | tencent | youku | mango | disney
        country: '',
        year: '',
        genre: '',
        minRating: '',
        seriesStatus: '', // '' | 'ongoing' | 'completed'
        sort: 'latest_episode_at',
        loading: false,
        errorType: '',
        errorMsg: ''
    };

    const animeState = {
        tab: 'all', // all | anime_movie | anime_series | latest | hot
        items: [],
        page: 1,
        year: '',
        sort: 'published_at',
        loading: false
    };

    const docState = {
        items: [],
        page: 1,
        country: '',
        year: '',
        sort: 'published_at',
        loading: false
    };

    const varietyState = {
        items: [],
        page: 1,
        country: '',
        year: '',
        sort: 'published_at',
        loading: false,
        seq: 0
    };

    const countryState = {
        slug: 'japan',
        mediaType: 'all', // all | movie | series | anime
        year: '',
        genre: '',
        sort: 'published_at',
        items: [],
        page: 1,
        loading: false
    };

    const rankingState = {
        mediaType: 'all', // all | movie | series | anime | documentary | variety
        tab: 'weekly_hot', // weekly_hot | top_rated | classic
        region: '', // '' | chinese | western | jpkr
        year: '', // '' means smart recency
        start: 0,
        seq: 0,
        items: [],
        loading: false,
        errorType: '',
        errorMsg: '',
        sourceLabel: '',
        updatedAt: 0
    };

    const myListState = {
        tab: 'mylist' // mylist | history
    };

    const searchState = {
        q: '',
        type: '', // '' | movie | series | anime | documentary
        country: '',
        year: '',
        genre: '',
        minRating: '',
        sort: 'published_at',
        page: 1,
        start: 0,
        rawItems: [],
        doubanItems: [],
        loading: false,
        error: ''
    };

    // --- Utilities ---
    function esc(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function registerItem(item) {
        if (item && item.id) {
            itemRegistry.set(item.id, item);
        }
        return item;
    }

    function mediaTypeLabel(type) {
        switch (type) {
            case 'movie': return '電影';
            case 'series': return '電視劇';
            case 'shortdrama': return '短劇';
            case 'anime': return '動漫';
            case 'documentary': return '紀錄片';
            case 'variety': return '綜藝';
            default: return '影視';
        }
    }

    function isTauriWebView() {
        return typeof window !== 'undefined' && (
            !!window.__TAURI_INTERNALS__ ||
            !!window.__TAURI__ ||
            window.location.hostname === 'tauri.localhost' ||
            window.location.protocol === 'tauri:'
        );
    }

    // --- URL Router (Clean paths on Web/Vercel + Safe History/Hash fallback on Tauri) ---
    function buildPath(page, param = '', queryObj = {}) {
        let base = '/';
        switch (page) {
            case 'home': base = '/'; break;
            case 'movies': base = '/movies'; break;
            case 'series': base = '/series'; break;
            case 'shortdrama': base = '/shortdrama'; break;
            case 'variety': base = '/variety'; break;
            case 'anime': base = '/anime'; break;
            case 'documentary': base = '/documentary'; break;
            case 'country': base = param ? `/country/${encodeURIComponent(param)}` : '/country'; break;
            case 'ranking': base = '/ranking'; break;
            case 'mylist': base = '/mylist'; break;
            case 'downloads': base = '/downloads'; break;
            case 'search': base = '/search'; break;
            case 'settings': base = '/settings'; break;
            default: base = '/'; break;
        }
        const qs = new URLSearchParams();
        Object.entries(queryObj || {}).forEach(([k, v]) => {
            if (v !== undefined && v !== null && String(v).trim() !== '') {
                qs.set(k, String(v).trim());
            }
        });
        const qStr = qs.toString();
        return qStr ? `${base}?${qStr}` : base;
    }

    function parseCurrentUrl() {
        let rawPath = window.location.pathname || '/';
        let rawSearch = window.location.search || '';

        // Support hash route fallback (e.g. #/movies or #/search?q=...)
        if (window.location.hash && window.location.hash.startsWith('#/')) {
            const hashPart = window.location.hash.slice(1);
            const qIdx = hashPart.indexOf('?');
            rawPath = qIdx >= 0 ? hashPart.slice(0, qIdx) : hashPart;
            rawSearch = qIdx >= 0 ? hashPart.slice(qIdx) : '';
        }

        // Handle legacy sessionStorage activeTab from player.html back navigation
        const legacyTab = sessionStorage.getItem('activeTab');
        if (legacyTab && (rawPath === '/' || rawPath === '/index.html') && !rawSearch && !window.location.hash) {
            sessionStorage.removeItem('activeTab');
            const tabMap = {
                home: { page: 'home', param: '' },
                search: { page: 'search', param: '' },
                filter: { page: 'movies', param: '' },
                history: { page: 'mylist', param: 'history' },
                settings: { page: 'settings', param: '' },
                movies: { page: 'movies', param: '' },
                series: { page: 'series', param: '' },
                shortdrama: { page: 'shortdrama', param: '' },
                variety: { page: 'variety', param: '' },
                mylist: { page: 'mylist', param: '' },
                downloads: { page: 'downloads', param: '' }
            };
            if (tabMap[legacyTab]) {
                return { ...tabMap[legacyTab], query: {} };
            }
        }

        const query = {};
        new URLSearchParams(rawSearch).forEach((v, k) => { query[k] = v; });

        const clean = rawPath.replace(/\/+$/, '') || '/';
        if (clean === '/' || clean === '/index.html') return { page: 'home', param: '', query };
        if (clean === '/movies') return { page: 'movies', param: '', query };
        if (clean === '/series') return { page: 'series', param: '', query };
        if (clean === '/shortdrama') return { page: 'shortdrama', param: '', query };
        if (clean === '/variety') return { page: 'variety', param: '', query };
        if (clean === '/anime') return { page: 'anime', param: '', query };
        if (clean === '/documentary') return { page: 'documentary', param: '', query };
        if (clean === '/country') return { page: 'country', param: '', query };
        if (clean.startsWith('/country/')) return { page: 'country', param: decodeURIComponent(clean.slice('/country/'.length)), query };
        if (clean === '/ranking') return { page: 'ranking', param: '', query };
        if (clean === '/mylist') return { page: 'mylist', param: '', query };
        if (clean === '/downloads') return { page: 'downloads', param: '', query };
        if (clean === '/search') return { page: 'search', param: '', query };
        if (clean === '/settings') return { page: 'settings', param: '', query };
        return { page: 'home', param: '', query };
    }

    function navigate(page, param = '', queryObj = {}, { replace = false } = {}) {
        closeMobileMenu();
        const url = buildPath(page, param, queryObj);
        try {
            if (isTauriWebView()) {
                // Inside Tauri WebView, hash URLs never break relative assets like player.html or image/nomedia.png
                const hashUrl = `#${url}`;
                if (replace) window.history.replaceState({ page, param, queryObj }, '', hashUrl);
                else window.history.pushState({ page, param, queryObj }, '', hashUrl);
            } else {
                if (replace) window.history.replaceState({ page, param, queryObj }, '', url);
                else window.history.pushState({ page, param, queryObj }, '', url);
            }
        } catch (e) {
            console.warn('[VantvRouter] history update skipped:', e);
        }

        currentRoute = { page, param: param || '', query: queryObj || {} };
        renderRoute(currentRoute);
        window.scrollTo({ top: 0, behavior: 'instant' });
    }

    function toggleMobileMenu() {
        const panel = document.getElementById('v2MobileMenuPanel');
        if (!panel) return;
        panel.classList.toggle('hidden');
    }

    function closeMobileMenu() {
        const panel = document.getElementById('v2MobileMenuPanel');
        if (panel) panel.classList.add('hidden');
    }

    function updateActiveNavIndicators(page) {
        document.querySelectorAll('[data-v2-nav]').forEach(el => {
            const target = el.getAttribute('data-v2-nav');
            el.classList.toggle('active', target === page);
        });
    }

    // --- Shared Card & Skeleton Rendering ---
    function renderSkeletonCards(count = 12, isShelf = false) {
        const cards = [];
        for (let i = 0; i < count; i++) {
            const inner = `
                <div class="v2-card" style="pointer-events:none;">
                    <div class="v2-poster-wrap v2-skeleton"></div>
                    <div class="v2-card-body">
                        <div class="v2-skeleton" style="height:14px;width:85%;"></div>
                        <div class="v2-skeleton" style="height:11px;width:55%;margin-top:6px;"></div>
                    </div>
                </div>
            `;
            cards.push(isShelf ? `<div class="v2-shelf-item">${inner}</div>` : inner);
        }
        return cards.join('');
    }

    function renderMediaCard(item, { isShelf = false, showPublishDate = false, showSeriesStatus = false, rankIndex = 0, sourceCount = 0 } = {}) {
        registerItem(item);
        const saved = window.VantvData.isInMyList(item);
        const safePoster = esc(item.poster_url || 'image/nomedia.png');
        const safeTitle = esc(item.title);
        const safeId = esc(item.id);
        const yearStr = item.release_year ? String(item.release_year) : '';
        const typeStr = mediaTypeLabel(item.media_type);
        const pubDateStr = showPublishDate && item.published_at ? `上架 ${window.VantvData.formatShortDate(item.published_at)}` : '';
        const statusStr = showSeriesStatus && item.series_status
            ? (item.series_status === 'completed' ? '已完結' : '連載中')
            : '';

        const topLeftBadge = rankIndex > 0
            ? `<span class="v2-badge-rank ${rankIndex <= 3 ? 'top-3' : ''}">#${rankIndex}</span>`
            : `<span class="v2-badge-top-left">${esc(statusStr || typeStr)}</span>`;

        const ratingBadge = item.rating
            ? `<span class="v2-badge-rating">★ ${item.rating}</span>`
            : '';

        const epBadge = (item.media_type === 'series' || item.media_type === 'anime') && item.latest_episode_label
            ? `<span class="v2-badge-ep">${esc(item.latest_episode_label)}</span>`
            : '';

        const subLeft = [yearStr, item.country || (item.genres && item.genres[0]) || typeStr].filter(Boolean).slice(0, 2).join(' · ');
        const subRight = (sourceCount > 1 ? `${sourceCount} 個片源` : '') || pubDateStr || item.platform || (item.source_name && item.provider === 'vod' ? item.source_name : '');

        const cardHtml = `
            <article class="v2-card" onclick="VantvApp.openItem('${safeId}')">
                <div class="v2-poster-wrap">
                    <img class="v2-poster-img"
                         src="${safePoster}"
                         data-original-src="${safePoster}"
                         alt="${safeTitle}"
                         loading="lazy"
                         referrerpolicy="no-referrer-when-downgrade"
                         onerror="if(window.VanTVDownload){window.VanTVDownload.loadImageFallback(this, this.dataset.originalSrc);}else{this.onerror=null;this.src='image/nomedia.png';}">
                    <div class="v2-poster-gradient"></div>
                    ${topLeftBadge}
                    <button type="button"
                            class="v2-card-fav-btn ${saved ? 'saved' : ''}"
                            title="${saved ? '移出我的片單' : '加入我的片單'}"
                            onclick="event.stopPropagation(); VantvApp.toggleSave('${safeId}', this)">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="${saved ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/>
                        </svg>
                    </button>
                    ${ratingBadge}
                    ${epBadge}
                </div>
                <div class="v2-card-body">
                    <h3 class="v2-card-title" title="${safeTitle}">${safeTitle}</h3>
                    <div class="v2-card-meta">
                        <span class="v2-card-subtag">${esc(subLeft || typeStr)}</span>
                        ${subRight ? `<span style="flex-shrink:0;color:#64748b;">${esc(subRight)}</span>` : ''}
                    </div>
                </div>
            </article>
        `;

        return isShelf ? `<div class="v2-shelf-item">${cardHtml}</div>` : cardHtml;
    }

    function openItem(itemId) {
        const item = itemRegistry.get(itemId) || window.VantvData.loadMyList().find(x => x.id === itemId);
        if (!item) return;

        if (item.provider === 'vod' && item.vod_id && item.source_code && typeof showDetails === 'function') {
            window._vantvCurrentDetailItem = item;
            showDetails(item.vod_id, item.title, item.source_code).then(ok => {
                if (ok) enhanceDetailsModalWithV2Meta(item);
            }).catch(() => {});
        } else {
            // Douban / catalog card -> jump straight to VANTV Search for this title so user gets all playable sources
            navigate('search', '', { q: item.title });
        }
    }

    function enhanceDetailsModalWithV2Meta(item) {
        const modalContent = document.getElementById('modalContent');
        if (!modalContent || !item) return;
        const existing = document.getElementById('v2ModalMetaBanner');
        if (existing) existing.remove();

        const saved = window.VantvData.isInMyList(item);
        const safeId = esc(item.id);
        const metaChips = [
            mediaTypeLabel(item.media_type),
            item.release_year ? `${item.release_year} 年` : '',
            item.country,
            ...(item.genres || []).slice(0, 3),
            item.rating ? `★ ${item.rating}` : '',
            item.series_status === 'completed' ? '已完結' : (item.series_status === 'ongoing' ? '連載中' : ''),
            item.latest_episode_label
        ].filter(Boolean);

        const banner = document.createElement('div');
        banner.id = 'v2ModalMetaBanner';
        banner.className = 'mb-4 p-4 rounded-xl border border-slate-700/60 bg-[#0d1526] flex flex-col sm:flex-row gap-4';
        banner.innerHTML = `
            <img src="${esc(item.poster_url || 'image/nomedia.png')}"
                 data-original-src="${esc(item.poster_url || 'image/nomedia.png')}"
                 alt="${esc(item.title)}"
                 referrerpolicy="no-referrer-when-downgrade"
                 onerror="if(window.VanTVDownload){window.VanTVDownload.loadImageFallback(this, this.dataset.originalSrc);}else{this.onerror=null;this.src='image/nomedia.png';}"
                 class="w-24 sm:w-28 aspect-[2/3] object-cover rounded-lg flex-shrink-0 border border-slate-700/50">
            <div class="flex-1 min-w-0 space-y-2">
                <div class="flex flex-wrap gap-1.5">
                    ${metaChips.map(c => `<span class="px-2 py-0.5 text-xs rounded bg-slate-800 text-slate-200 border border-slate-700/70">${esc(c)}</span>`).join('')}
                </div>
                ${item.directors && item.directors.length > 0 ? `<p class="text-xs text-slate-400"><strong class="text-slate-300">導演：</strong>${esc(item.directors.slice(0, 4).join(' / '))}</p>` : ''}
                ${item.actors && item.actors.length > 0 ? `<p class="text-xs text-slate-400 line-clamp-2"><strong class="text-slate-300">演員：</strong>${esc(item.actors.slice(0, 8).join(' / '))}</p>` : ''}
                ${item.description ? `<p class="text-xs text-slate-300 leading-relaxed line-clamp-3">${esc(item.description)}</p>` : ''}
                <div class="pt-1 flex flex-wrap gap-2">
                    <button type="button" onclick="VantvApp.toggleSave('${safeId}', this, true)" class="v2-btn-secondary" style="padding:6px 12px;font-size:12px;">
                        ${saved ? '✓ 已在我的片單' : '+ 加入我的片單'}
                    </button>
                </div>
            </div>
        `;
        modalContent.insertBefore(banner, modalContent.firstChild);

        const sources = sourceGroups.get(item.id) || [];
        if (sources.length > 1) {
            const row = document.createElement('div');
            row.className = 'flex flex-wrap items-center gap-1.5 mb-3 w-full';
            row.innerHTML = '<span class="text-xs text-slate-400">切換片源：</span>' + sources.map(s => `
                <button type="button" onclick="VantvApp.openItem('${esc(s.id)}')"
                        class="px-2.5 py-1 text-xs rounded-lg border ${s.id === item.id ? 'bg-blue-600 border-blue-400 text-white' : 'bg-[#0d1526] border-slate-700 text-slate-300'}">${esc(s.source_name)}</button>`).join('');
            banner.after(row);
        }
    }

    function toggleSave(itemId, btnEl, isTextBtn = false) {
        const item = itemRegistry.get(itemId) || window.VantvData.loadMyList().find(x => x.id === itemId);
        if (!item) return;
        const nowSaved = window.VantvData.toggleMyList(item);
        if (btnEl) {
            if (isTextBtn) {
                btnEl.textContent = nowSaved ? '✓ 已在我的片單' : '+ 加入我的片單';
            } else {
                btnEl.classList.toggle('saved', nowSaved);
                btnEl.title = nowSaved ? '移出我的片單' : '加入我的片單';
                const svg = btnEl.querySelector('svg');
                if (svg) svg.setAttribute('fill', nowSaved ? 'currentColor' : 'none');
            }
        }
        if (typeof showToast === 'function') {
            showToast(nowSaved ? `已加入我的片單：${item.title}` : `已移出我的片單：${item.title}`, 'success');
        }
        if (currentRoute.page === 'mylist' && myListState.tab === 'mylist') {
            renderMyListView();
        }
    }

    // =========================================================================
    // 1. HOME VIEW (Strict 9-block Netflix order)
    // =========================================================================
    function formatWatchTime(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const r = s % 60;
        if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
        return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    }

    function renderContinueWatchingHtml() {
        let history = [];
        try {
            history = JSON.parse(localStorage.getItem('viewingHistory') || '[]');
        } catch (_) { history = []; }
        if (!Array.isArray(history) || history.length === 0) return '';

        const recent = history.slice(0, 8);
        return `
            <section class="v2-section">
                <div class="v2-section-header">
                    <h2 class="v2-section-title">繼續觀看</h2>
                    <button type="button" class="v2-more-link" onclick="VantvApp.navigate('mylist', 'history')">完整紀錄 →</button>
                </div>
                <div class="flex gap-3 overflow-x-auto pb-2" style="scrollbar-width:none;">
                    ${recent.map(h => {
                        const safeUrl = String(h.url || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                        const safeTitle = String(h.title || '未知影片').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                        const epIdx = Number(h.episodeIndex || 0);
                        const pos = Number(h.playbackPosition || 0);
                        const dur = Number(h.duration || 0);
                        const pct = (dur > 10 && pos > 0) ? Math.max(3, Math.min(100, Math.round((pos / dur) * 100))) : 0;
                        const timeLabel = pos > 10 ? `已看到 ${formatWatchTime(pos)}` : '從頭播放';
                        return `
                            <div class="flex-shrink-0 w-56 sm:w-64 p-3.5 rounded-xl bg-[#0d1526] border border-slate-700/50 hover:border-sky-400/60 cursor-pointer transition flex flex-col justify-between gap-2.5"
                                 onclick="if(typeof playFromHistory==='function') playFromHistory('${safeUrl}', '${safeTitle}', ${epIdx}, ${pos})">
                                <div>
                                    <div class="flex items-center justify-between gap-2">
                                        <span class="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-blue-600/25 text-sky-300 border border-sky-400/30">第 ${epIdx + 1} 集</span>
                                        <span class="text-[11px] text-slate-400 truncate">${esc(h.sourceName || '')}</span>
                                    </div>
                                    <div class="font-semibold text-sm text-slate-100 truncate mt-2" title="${esc(h.title || '未知影片')}">${esc(h.title || '未知影片')}</div>
                                    <div class="text-xs text-slate-400 mt-1">${esc(timeLabel)}</div>
                                </div>
                                <div class="h-1 bg-slate-800 rounded-full overflow-hidden">
                                    <div style="height:100%;width:${pct || 12}%;background:#38bdf8;"></div>
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            </section>
        `;
    }

    function renderHomeShell() {
        const root = document.getElementById('v2AppRoot');
        if (!root) return;

        root.innerHTML = `
            <!-- 2. Hero 精選推薦 -->
            <section id="v2HeroSection" class="v2-hero">
                <div class="v2-hero-content">
                    <div class="v2-hero-inner">
                        <div class="v2-skeleton" style="height:36px;width:280px;margin-bottom:12px;"></div>
                        <div class="v2-skeleton" style="height:16px;width:200px;margin-bottom:14px;"></div>
                        <div class="v2-skeleton" style="height:48px;width:100%;max-width:480px;"></div>
                    </div>
                </div>
            </section>

            <div class="v2-container">
                ${renderContinueWatchingHtml()}

                <!-- 3. 最新上架（首頁最重要區塊，依 published_at DESC） -->
                <section class="v2-section">
                    <div class="v2-section-header">
                        <div class="flex items-center gap-3 flex-wrap">
                            <h2 class="v2-section-title">最新上架</h2>
                            <span id="v2LastUpdatedLabel" class="text-xs text-slate-400"></span>
                        </div>
                        <div class="flex items-center gap-2">
                            <button type="button" class="v2-tab" style="padding:4px 10px;font-size:12px;" onclick="VantvApp.refreshCatalog()">⟳ 更新片單</button>
                            <button type="button" class="v2-more-link" onclick="VantvApp.navigate('search', '', { sort: 'published_at' })">查看更多 →</button>
                        </div>
                    </div>
                    <div id="v2HomeLatestPublished" class="v2-shelf">${renderSkeletonCards(8, true)}</div>
                </section>

                <!-- 4. 最新電影 -->
                <section class="v2-section">
                    <div class="v2-section-header">
                        <h2 class="v2-section-title">最新電影</h2>
                        <button type="button" class="v2-more-link" onclick="VantvApp.navigate('movies')">全部電影 →</button>
                    </div>
                    <div id="v2HomeLatestMovies" class="v2-shelf">${renderSkeletonCards(8, true)}</div>
                </section>

                <!-- 5. 最新電視劇（依 latest_episode_at DESC，支援快速進入各大串流平台分類） -->
                <section class="v2-section">
                    <div class="v2-section-header">
                        <h2 class="v2-section-title">最新電視劇</h2>
                        <button type="button" class="v2-more-link" onclick="VantvApp.navigate('series')">全部電視劇 →</button>
                    </div>
                    <div class="v2-tabs mb-3">
                        ${(window.VantvData.SERIES_PLATFORMS || []).map(p => `
                            <button type="button" class="v2-tab" style="padding:4px 10px;font-size:12px;" onclick="VantvApp.navigate('series', '', ${p.slug ? `{ platform: '${p.slug}' }` : '{}'})">${esc(p.label)}</button>
                        `).join('')}
                    </div>
                    <div id="v2HomeLatestSeries" class="v2-shelf">${renderSkeletonCards(8, true)}</div>
                </section>

                <!-- 5B. 紅果短劇精選 -->
                <section class="v2-section">
                    <div class="v2-section-header">
                        <h2 class="v2-section-title">紅果短劇專區</h2>
                        <button type="button" class="v2-more-link" onclick="VantvApp.navigate('shortdrama')">進入紅果專區 →</button>
                    </div>
                    <div id="v2HomeShortDrama" class="v2-shelf">${renderSkeletonCards(8, true)}</div>
                </section>

                <!-- 5C. 綜藝專區 -->
                <section class="v2-section">
                    <div class="v2-section-header">
                        <h2 class="v2-section-title">綜藝專區</h2>
                        <button type="button" class="v2-more-link" onclick="VantvApp.navigate('variety')">全部綜藝 →</button>
                    </div>
                    <div id="v2HomeVarietyShelf" class="v2-shelf">${renderSkeletonCards(8, true)}</div>
                </section>

                <!-- 6. 動漫專區 -->
                <section class="v2-section">
                    <div class="v2-section-header">
                        <h2 class="v2-section-title">動漫專區</h2>
                        <button type="button" class="v2-more-link" onclick="VantvApp.navigate('anime')">進入動漫館 →</button>
                    </div>
                    <div class="v2-tabs mb-3" id="v2HomeAnimeTabs">
                        <button type="button" class="v2-tab ${homeState.animeTab === 'anime_movie' ? 'active' : ''}" onclick="VantvApp.switchHomeAnimeTab('anime_movie')">動畫電影</button>
                        <button type="button" class="v2-tab ${homeState.animeTab === 'anime_series' ? 'active' : ''}" onclick="VantvApp.switchHomeAnimeTab('anime_series')">動畫影集</button>
                        <button type="button" class="v2-tab ${homeState.animeTab === 'latest' ? 'active' : ''}" onclick="VantvApp.switchHomeAnimeTab('latest')">最新動漫</button>
                        <button type="button" class="v2-tab ${homeState.animeTab === 'hot' ? 'active' : ''}" onclick="VantvApp.switchHomeAnimeTab('hot')">熱門動漫</button>
                    </div>
                    <div id="v2HomeAnimeShelf" class="v2-shelf">${renderSkeletonCards(8, true)}</div>
                </section>

                <!-- 7. 紀錄片專區 -->
                <section class="v2-section">
                    <div class="v2-section-header">
                        <h2 class="v2-section-title">紀錄片專區</h2>
                        <button type="button" class="v2-more-link" onclick="VantvApp.navigate('documentary')">全部紀錄片 →</button>
                    </div>
                    <div id="v2HomeDocShelf" class="v2-shelf">${renderSkeletonCards(8, true)}</div>
                </section>

                <!-- 8. 國家地區專區 -->
                <section class="v2-section">
                    <div class="v2-section-header">
                        <h2 class="v2-section-title">國家地區專區</h2>
                        <button type="button" class="v2-more-link" onclick="VantvApp.navigate('country')">探索全部地區 →</button>
                    </div>
                    <div class="v2-country-grid">
                        ${window.VantvData.COUNTRIES.map(c => `
                            <button type="button" class="v2-country-card" onclick="VantvApp.navigate('country', '${c.slug}')">
                                <span class="v2-country-flag">${c.flag}</span>
                                <span class="v2-country-name">${esc(c.name)}</span>
                            </button>
                        `).join('')}
                    </div>
                </section>

                <!-- 9. 排行榜（支援電影／電視劇／動漫／紀錄片／綜藝分類榜單） -->
                <section class="v2-section">
                    <div class="v2-section-header">
                        <h2 class="v2-section-title">排行榜</h2>
                        <button type="button" class="v2-more-link" onclick="VantvApp.openFullRanking()">完整榜單 →</button>
                    </div>
                    <div class="v2-tabs mb-2" id="v2HomeRankingTypeTabs">
                        ${(window.VantvData.RANKING_TYPES || []).map(rt => `
                            <button type="button" data-rank-type="${rt.slug}" class="v2-tab ${homeState.rankingType === rt.slug ? 'active' : ''}" onclick="VantvApp.switchHomeRankingType('${rt.slug}')">${esc(rt.shortLabel || rt.label)}</button>
                        `).join('')}
                    </div>
                    <div class="v2-tabs mb-3" id="v2HomeRankingTabs">
                        <button type="button" class="v2-tab ${homeState.rankingTab === 'weekly_hot' ? 'active' : ''}" onclick="VantvApp.switchHomeRankingTab('weekly_hot')">近期熱門</button>
                        <button type="button" class="v2-tab ${homeState.rankingTab === 'top_rated' ? 'active' : ''}" onclick="VantvApp.switchHomeRankingTab('top_rated')">高分榜</button>
                        <button type="button" class="v2-tab ${homeState.rankingTab === 'classic' ? 'active' : ''}" onclick="VantvApp.switchHomeRankingTab('classic')">經典榜</button>
                    </div>
                    <div id="v2HomeRankingNotice" class="hidden mb-2 px-3 py-1.5 rounded-lg bg-amber-950/40 border border-amber-500/30 text-xs text-amber-200"></div>
                    <div id="v2HomeRankingShelf" class="v2-shelf">${renderSkeletonCards(8, true)}</div>
                </section>
            </div>
        `;
    }

    function renderHeroBanner(idx = 0) {
        const section = document.getElementById('v2HeroSection');
        if (!section || heroItems.length === 0) return;

        heroIndex = ((idx % heroItems.length) + heroItems.length) % heroItems.length;
        const item = registerItem(heroItems[heroIndex]);
        const saved = window.VantvData.isInMyList(item);
        const safeId = esc(item.id);
        const bgUrl = esc(item.backdrop_url || item.poster_url || 'image/nomedia.png');
        const metaParts = [
            item.release_year ? `${item.release_year}` : '',
            mediaTypeLabel(item.media_type),
            item.country,
            ...(item.genres || []).slice(0, 2)
        ].filter(Boolean);

        section.innerHTML = `
            <img class="v2-hero-bg"
                 src="${bgUrl}"
                 data-original-src="${bgUrl}"
                 alt="${esc(item.title)}"
                 referrerpolicy="no-referrer-when-downgrade"
                 onerror="if(window.VanTVDownload){window.VanTVDownload.loadImageFallback(this, this.dataset.originalSrc);}else{this.onerror=null;this.src='image/nomedia.png';}">
            <div class="v2-hero-scrim"></div>
            <div class="v2-hero-content">
                <div class="v2-hero-inner">
                    <div class="v2-hero-meta">
                        <span class="px-2 py-0.5 rounded bg-blue-600/80 text-white text-xs font-semibold">精選推薦</span>
                        ${item.rating ? `<span style="color:#f59e0b;font-weight:700;">★ ${item.rating}</span>` : ''}
                        ${metaParts.map(m => `<span>${esc(m)}</span>`).join('<span style="opacity:0.4;">•</span>')}
                        ${item.latest_episode_label ? `<span class="px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-400/30 text-xs">${esc(item.latest_episode_label)}</span>` : ''}
                    </div>
                    <h1 class="v2-hero-title">${esc(item.title)}</h1>
                    <p class="v2-hero-desc">${esc(item.description || (item.actors && item.actors.length ? `主演：${item.actors.slice(0, 5).join(' / ')}` : '點擊查看完整簡介與播放片源。'))}</p>
                    <div class="v2-hero-actions">
                        <button type="button" class="v2-btn-primary" onclick="VantvApp.openItem('${safeId}')">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                            立即觀看 / 詳情
                        </button>
                        <button type="button" class="v2-btn-secondary" onclick="VantvApp.toggleSave('${safeId}', this, true)">
                            ${saved ? '✓ 已在我的片單' : '+ 加入片單'}
                        </button>
                    </div>
                </div>
            </div>
            <div class="v2-hero-dots">
                ${heroItems.map((_, i) => `<button type="button" class="v2-hero-dot ${i === heroIndex ? 'active' : ''}" onclick="VantvApp.selectHero(${i})" aria-label="精選 ${i + 1}"></button>`).join('')}
            </div>
        `;
    }

    function startHeroRotation() {
        if (heroTimer) clearInterval(heroTimer);
        if (heroItems.length <= 1) return;
        heroTimer = setInterval(() => {
            if (currentRoute.page === 'home') {
                renderHeroBanner(heroIndex + 1);
            }
        }, 7000);
    }

    async function loadHomeView() {
        renderHomeShell();

        const [latestAll, movies, series, anime, docs] = await Promise.all([
            window.VantvData.fetchVodFeed({ mediaType: 'all', page: 1, maxSources: 2 }),
            window.VantvData.fetchVodFeed({ mediaType: 'movie', page: 1, maxSources: 2 }),
            window.VantvData.fetchVodFeed({ mediaType: 'series', page: 1, maxSources: 2 }),
            window.VantvData.fetchVodFeed({ mediaType: 'anime', page: 1, maxSources: 2 }),
            window.VantvData.fetchVodFeed({ mediaType: 'documentary', page: 1, maxSources: 2 })
        ]);

        if (currentRoute.page !== 'home') return;

        homeState.vodPool = latestAll;
        homeState.moviePool = movies;
        homeState.seriesPool = series;
        homeState.animePool = anime;
        homeState.docPool = docs;

        const nowDate = new Date();
        const currentYear = nowDate.getFullYear();
        const updatedEl = document.getElementById('v2LastUpdatedLabel');
        if (updatedEl) {
            const hh = String(nowDate.getHours()).padStart(2, '0');
            const mm = String(nowDate.getMinutes()).padStart(2, '0');
            updatedEl.textContent = `已同步最新片單 (${hh}:${mm})`;
        }

        // Merge latestAll + freshly fetched movies + series so 最新上架 always contains both newest movies & newest series
        const mergedLatestMap = new Map();
        for (const it of [...latestAll, ...movies, ...series]) {
            if (it.media_type !== 'movie' && it.media_type !== 'series') continue;
            const k = `${it.media_type}:${it.title.toLowerCase()}`;
            const prev = mergedLatestMap.get(k);
            if (!prev || (it.published_at || 0) > (prev.published_at || 0)) {
                mergedLatestMap.set(k, it);
            }
        }
        const mergedLatestPool = Array.from(mergedLatestMap.values());

        // 1) Hero featured: prefer recent real releases (currentYear - 1 or newer) sorted by published_at DESC
        const sortedForHero = window.VantvData.sortMediaItems(
            mergedLatestPool.filter(i => i.poster_url && i.poster_url.startsWith('http')),
            'published_at'
        );
        const recentForHero = sortedForHero.filter(i => i.release_year >= currentYear - 1);
        const heroCandidates = recentForHero.length >= 3 ? recentForHero : sortedForHero;
        const seenHero = new Set();
        heroItems = [];
        for (const it of heroCandidates) {
            if (!seenHero.has(it.title) && (it.description || it.rating)) {
                seenHero.add(it.title);
                heroItems.push(it);
                if (heroItems.length >= 5) break;
            }
        }
        if (heroItems.length === 0) heroItems = heroCandidates.slice(0, 5);
        renderHeroBanner(0);
        startHeroRotation();

        // 2) 最新上架: Movies + Series strictly ORDER BY published_at DESC (NOT release_year!)
        const latestPublished = window.VantvData.sortMediaItems(mergedLatestPool, 'published_at').slice(0, 18);
        const pubEl = document.getElementById('v2HomeLatestPublished');
        if (pubEl) {
            pubEl.innerHTML = latestPublished.length > 0
                ? latestPublished.map(i => renderMediaCard(i, { isShelf: true, showPublishDate: true })).join('')
                : `<div class="v2-empty-state w-full">暫無最新上架資料，請確認設定中的影片來源。</div>`;
        }

        // 3) 最新電影: Movies ONLY, ORDER BY published_at DESC
        const latestMovies = window.VantvData.sortMediaItems(
            movies.filter(i => i.media_type === 'movie'),
            'published_at'
        ).slice(0, 18);
        const movEl = document.getElementById('v2HomeLatestMovies');
        if (movEl) {
            movEl.innerHTML = latestMovies.length > 0
                ? latestMovies.map(i => renderMediaCard(i, { isShelf: true, showPublishDate: true })).join('')
                : `<div class="v2-empty-state w-full">暫無最新電影資料</div>`;
        }

        // 4) 最新電視劇: Series ONLY, ORDER BY latest_episode_at DESC, showing latest episode
        const latestSeries = window.VantvData.sortMediaItems(
            series.filter(i => i.media_type === 'series'),
            'latest_episode_at'
        ).slice(0, 18);
        const serEl = document.getElementById('v2HomeLatestSeries');
        if (serEl) {
            serEl.innerHTML = latestSeries.length > 0
                ? latestSeries.map(i => renderMediaCard(i, { isShelf: true, showSeriesStatus: true })).join('')
                : `<div class="v2-empty-state w-full">暫無最新電視劇資料</div>`;
        }

        // 4B) 紅果短劇精選（異步載入，不拖慢首頁主區塊）
        if (window.VantvData && typeof window.VantvData.fetchShortDramaFeed === 'function') {
            window.VantvData.fetchShortDramaFeed({ subTab: 'all', page: 1, maxSources: 2 }).then(sdItems => {
                const sdEl = document.getElementById('v2HomeShortDrama');
                if (!sdEl || currentRoute.page !== 'home') return;
                const list = (sdItems || []).slice(0, 18);
                sdEl.innerHTML = list.length > 0
                    ? list.map(i => renderMediaCard(i, { isShelf: true, showSeriesStatus: true })).join('')
                    : `<div class="v2-empty-state w-full">暫無短劇資料，請點右上角「更新片單」重試</div>`;
            }).catch(() => {});
        }

        // 4C) 綜藝專區（異步載入，不拖慢首頁主區塊）
        window.VantvData.fetchVodFeed({ mediaType: 'variety', page: 1, maxSources: 2 }).then(async varItems => {
            let list = window.VantvData.sortMediaItems(varItems || [], 'published_at').slice(0, 16);
            if (list.length < 4) {
                const doubanVar = await window.VantvData.fetchDoubanFeed({ tags: '综艺', sort: 'T', mediaTypeHint: 'variety' });
                list = [...list, ...doubanVar].slice(0, 16);
            }
            const varEl = document.getElementById('v2HomeVarietyShelf');
            if (!varEl || currentRoute.page !== 'home') return;
            varEl.innerHTML = list.length > 0
                ? list.map(i => renderMediaCard(i, { isShelf: true, showPublishDate: true })).join('')
                : `<div class="v2-empty-state w-full">暫無綜藝資料</div>`;
        }).catch(() => {});

        // 5) 動漫專區
        switchHomeAnimeTab(homeState.animeTab);

        // 6) 紀錄片專區 (VOD documentary, supplemented by Douban 紀錄片 only if VOD source has few)
        let docItems = window.VantvData.sortMediaItems(docs, 'published_at').slice(0, 14);
        if (docItems.length < 4) {
            const doubanDocs = await window.VantvData.fetchDoubanFeed({ tags: '纪录片', sort: 'R', mediaTypeHint: 'documentary' });
            docItems = [...docItems, ...doubanDocs].slice(0, 14);
        }
        const docEl = document.getElementById('v2HomeDocShelf');
        if (docEl && currentRoute.page === 'home') {
            docEl.innerHTML = docItems.length > 0
                ? docItems.map(i => renderMediaCard(i, { isShelf: true })).join('')
                : `<div class="v2-empty-state w-full">暫無紀錄片資料</div>`;
        }

        // 7) 排行榜
        switchHomeRankingTab(homeState.rankingTab);
    }

    async function switchHomeAnimeTab(tab) {
        homeState.animeTab = tab;
        const tabsEl = document.getElementById('v2HomeAnimeTabs');
        if (tabsEl) {
            const keys = ['anime_movie', 'anime_series', 'latest', 'hot'];
            tabsEl.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', keys[i] === tab));
        }
        const shelf = document.getElementById('v2HomeAnimeShelf');
        if (!shelf) return;

        shelf.innerHTML = renderSkeletonCards(8, true);
        let items = [];
        const currentYear = new Date().getFullYear();
        if (tab === 'anime_movie') {
            items = homeState.animePool.filter(i => window.VantvData.detectAnimeSubType(i) === 'anime_movie');
            if (items.length < 6) {
                const douban = await window.VantvData.fetchDoubanFeed({ tags: '电影', genres: '动画', year_range: `${currentYear - 1},${currentYear}`, sort: 'R', mediaTypeHint: 'anime' });
                items = [...items, ...douban];
            }
        } else if (tab === 'anime_series') {
            items = homeState.animePool.filter(i => window.VantvData.detectAnimeSubType(i) === 'anime_series');
            if (items.length < 6) {
                const douban = await window.VantvData.fetchDoubanFeed({ tags: '电视剧', genres: '动画', year_range: `${currentYear - 1},${currentYear}`, sort: 'R', mediaTypeHint: 'anime' });
                items = [...items, ...douban];
            }
        } else if (tab === 'latest') {
            items = window.VantvData.sortMediaItems(homeState.animePool, 'published_at');
        } else {
            items = await window.VantvData.fetchDoubanFeed({ tags: '动画', year_range: `${currentYear - 1},${currentYear}`, sort: 'T', mediaTypeHint: 'anime' });
        }

        if (currentRoute.page !== 'home') return;
        shelf.innerHTML = items.length > 0
            ? items.slice(0, 14).map(i => renderMediaCard(i, { isShelf: true })).join('')
            : `<div class="v2-empty-state w-full">暫無符合條件的動漫作品</div>`;
    }

    async function switchHomeRankingType(mediaType) {
        homeState.rankingType = mediaType || 'all';
        const typeTabsEl = document.getElementById('v2HomeRankingTypeTabs');
        if (typeTabsEl) {
            typeTabsEl.querySelectorAll('button').forEach(b => {
                b.classList.toggle('active', b.getAttribute('data-rank-type') === homeState.rankingType);
            });
        }
        return switchHomeRankingTab(homeState.rankingTab);
    }

    function openFullRanking() {
        navigate('ranking', '', {
            type: homeState.rankingType || 'all',
            tab: homeState.rankingTab || 'weekly_hot'
        });
    }

    function normalizeRankingTab(tab) {
        if (!tab || tab === 'most_viewed') return 'weekly_hot';
        return ['weekly_hot', 'top_rated', 'classic'].includes(tab) ? tab : 'weekly_hot';
    }

    function normalizeRankingRegion(region) {
        const list = window.VantvData.RANKING_REGIONS || [];
        return list.some(r => r.slug === region) ? region : '';
    }

    async function switchHomeRankingTab(tab) {
        const safeTab = normalizeRankingTab(tab);
        homeState.rankingTab = safeTab;
        homeState.rankingSeq = (homeState.rankingSeq || 0) + 1;
        const seq = homeState.rankingSeq;
        const tabsEl = document.getElementById('v2HomeRankingTabs');
        if (tabsEl) {
            const keys = ['weekly_hot', 'top_rated', 'classic'];
            tabsEl.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', keys[i] === safeTab));
        }
        const shelf = document.getElementById('v2HomeRankingShelf');
        const noticeEl = document.getElementById('v2HomeRankingNotice');
        if (!shelf) return;

        if (noticeEl) noticeEl.classList.add('hidden');
        shelf.innerHTML = renderSkeletonCards(8, true);
        const items = await fetchRankingItems(safeTab, homeState.rankingType || 'all', 0, '', '');
        if (seq !== homeState.rankingSeq || currentRoute.page !== 'home') return;

        if (noticeEl) {
            if (items.rankingSource === 'vod_fallback' && items.length > 0) {
                noticeEl.textContent = `註：目前改用影視站片單作為備援（${items.rankingFallbackReason || '豆瓣暫無回應'}）。`;
                noticeEl.classList.remove('hidden');
            } else {
                noticeEl.classList.add('hidden');
            }
        }

        shelf.innerHTML = items.length > 0
            ? items.slice(0, 14).map((i, idx) => renderMediaCard(i, { isShelf: true, rankIndex: idx + 1 })).join('')
            : `<div class="v2-empty-state w-full">暫無排行榜資料</div>`;
    }

    async function fetchRankingItems(tab, mediaType = 'all', start = 0, yearVal = '', regionVal = '') {
        const safeTab = normalizeRankingTab(tab);
        const safeRegion = normalizeRankingRegion(regionVal);
        const currentYear = new Date().getFullYear();
        const typeList = window.VantvData.RANKING_TYPES || [];
        const typeCfg = typeList.find(r => r.slug === mediaType) || { slug: 'all', doubanTag: '' };
        const regionList = window.VantvData.RANKING_REGIONS || [{ slug: '', label: '全部地區', doubanCountries: [''] }];
        const regionCfg = regionList.find(r => r.slug === safeRegion) || regionList[0];
        const doubanCountriesList = Array.isArray(regionCfg.doubanCountries) && regionCfg.doubanCountries.length > 0
            ? regionCfg.doubanCountries
            : [''];
        const doubanTag = typeCfg.doubanTag || '';
        const hint = mediaType || 'all';
        const yCfg = yearVal ? (window.VantvData.YEAR_OPTIONS || []).find(y => y.value === yearVal) : null;
        const explicitYearRange = yCfg && yCfg.range ? yCfg.range : '';

        const doubanSort = (safeTab === 'top_rated' || safeTab === 'classic') ? 'S' : 'T';
        const effectiveYearRange = safeTab === 'classic'
            ? (explicitYearRange || '1900,2019')
            : (safeTab === 'top_rated'
                ? explicitYearRange
                : (explicitYearRange || `${currentYear - 1},${currentYear}`));

        let items = [];
        if (doubanCountriesList.length === 1) {
            items = await window.VantvData.fetchDoubanFeed({
                sort: doubanSort,
                tags: doubanTag,
                countries: doubanCountriesList[0],
                year_range: effectiveYearRange,
                start,
                mediaTypeHint: hint,
                countryHint: regionCfg.slug ? regionCfg.label : ''
            });
        } else {
            const batches = await Promise.all(doubanCountriesList.map(countryName =>
                window.VantvData.fetchDoubanFeed({
                    sort: doubanSort,
                    tags: doubanTag,
                    countries: countryName,
                    year_range: effectiveYearRange,
                    start,
                    mediaTypeHint: hint,
                    countryHint: countryName
                })
            ));
            const okBatches = batches.filter(b => !b.doubanStatus || b.doubanStatus === 'ok');
            if (okBatches.length === 0) {
                items = batches[0] || [];
            } else {
                const merged = [];
                const seen = new Set();
                if (doubanSort === 'S') {
                    for (const b of okBatches) {
                        for (const it of b) {
                            const k = (it.title || '').toLowerCase();
                            if (!seen.has(k)) { seen.add(k); merged.push(it); }
                        }
                    }
                    merged.sort((a, b) => (b.rating || -1) - (a.rating || -1));
                } else {
                    const maxLen = Math.max(...okBatches.map(b => b.length), 0);
                    for (let idx = 0; idx < maxLen; idx++) {
                        for (const b of okBatches) {
                            const it = b[idx];
                            if (!it) continue;
                            const k = (it.title || '').toLowerCase();
                            if (!seen.has(k)) { seen.add(k); merged.push(it); }
                        }
                    }
                }
                merged.doubanStatus = 'ok';
                items = merged;
            }
        }

        // Honest fallback to real VOD items if Douban is disabled or empty
        if (items.length === 0 && start === 0 && mediaType !== 'variety' && !safeRegion) {
            const vodFallback = await window.VantvData.fetchVodMultiPage({
                mediaType: mediaType === 'all' ? 'all' : mediaType,
                pages: [1, 2],
                maxSources: 2
            });
            const sortedFallback = window.VantvData.sortMediaItems(vodFallback, (safeTab === 'top_rated' || safeTab === 'classic') ? 'rating' : 'published_at');
            sortedFallback.rankingSource = 'vod_fallback';
            sortedFallback.rankingFallbackReason = items.doubanStatus === 'disabled'
                ? '豆瓣推薦輔助已關閉'
                : (items.doubanStatus === 'error' ? (items.doubanErrorMsg || '豆瓣暫時無回應') : '豆瓣暫無符合資料');
            sortedFallback.doubanStatus = items.doubanStatus || 'ok';
            sortedFallback.doubanErrorMsg = items.doubanErrorMsg || '';
            return sortedFallback;
        }
        items.rankingSource = 'douban';
        return items;
    }

    function refreshCatalog() {
        if (window.VantvData && typeof window.VantvData.clearAllCaches === 'function') {
            window.VantvData.clearAllCaches();
        }
        if (typeof showToast === 'function') {
            showToast('正在從片源重新抓取最新片單...', 'info');
        }
        renderRoute(currentRoute);
    }

    // =========================================================================
    // 2. MOVIES PAGE (/movies) — Movies ONLY, default published_at DESC
    // =========================================================================
    function renderMoviesShell() {
        const root = document.getElementById('v2AppRoot');
        if (!root) return;

        root.innerHTML = `
            <div class="v2-container py-6">
                <div class="v2-section-header">
                    <h1 class="v2-section-title" style="font-size:22px;">電影探索</h1>
                    <span id="v2MoviesCount" class="text-xs text-slate-400">載入中...</span>
                </div>

                <div class="v2-filter-panel">
                    <div class="v2-filter-row">
                        <span class="v2-filter-label">國家地區</span>
                        <select id="v2MovCountry" class="v2-select" onchange="VantvApp.updateMovieFilter('country', this.value)">
                            <option value="">全部國家</option>
                            ${window.VantvData.COUNTRIES.map(c => `<option value="${c.slug}" ${moviesState.country === c.slug ? 'selected' : ''}>${c.flag} ${esc(c.name)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">上映年份</span>
                        <select id="v2MovYear" class="v2-select" onchange="VantvApp.updateMovieFilter('year', this.value)">
                            ${window.VantvData.YEAR_OPTIONS.map(y => `<option value="${y.value}" ${moviesState.year === y.value ? 'selected' : ''}>${esc(y.label)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">電影類型</span>
                        <select id="v2MovGenre" class="v2-select" onchange="VantvApp.updateMovieFilter('genre', this.value)">
                            <option value="">全部類型</option>
                            ${window.VantvData.GENRE_LIST.map(g => `<option value="${esc(g.label)}" ${moviesState.genre === g.label ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">最低評分</span>
                        <select id="v2MovRating" class="v2-select" onchange="VantvApp.updateMovieFilter('minRating', this.value)">
                            <option value="">不限評分</option>
                            <option value="8" ${moviesState.minRating === '8' ? 'selected' : ''}>8.0 分以上</option>
                            <option value="7" ${moviesState.minRating === '7' ? 'selected' : ''}>7.0 分以上</option>
                            <option value="6" ${moviesState.minRating === '6' ? 'selected' : ''}>6.0 分以上</option>
                        </select>
                    </div>

                    <div class="v2-filter-row">
                        <span class="v2-filter-label">演員/導演</span>
                        <input id="v2MovActor" type="text" class="v2-input" placeholder="篩選演員..." value="${esc(moviesState.actor)}" oninput="VantvApp.updateMovieFilter('actor', this.value)">
                        <input id="v2MovDirector" type="text" class="v2-input" placeholder="篩選導演..." value="${esc(moviesState.director)}" oninput="VantvApp.updateMovieFilter('director', this.value)">

                        <span class="v2-filter-label">排序方式</span>
                        <select id="v2MovSort" class="v2-select" onchange="VantvApp.updateMovieFilter('sort', this.value)">
                            <option value="published_at" ${moviesState.sort === 'published_at' ? 'selected' : ''}>最新上架</option>
                            <option value="release_date" ${moviesState.sort === 'release_date' ? 'selected' : ''}>最新上映</option>
                            <option value="rating" ${moviesState.sort === 'rating' ? 'selected' : ''}>評分最高</option>
                            <option value="view_count" ${moviesState.sort === 'view_count' ? 'selected' : ''}>觀看次數最多</option>
                            <option value="title" ${moviesState.sort === 'title' ? 'selected' : ''}>片名排序</option>
                        </select>

                        <button type="button" class="v2-tab" onclick="VantvApp.resetMovieFilters()">清除篩選</button>
                    </div>
                </div>

                <div id="v2MoviesGrid" class="v2-poster-grid">${renderSkeletonCards(12)}</div>
                <div class="mt-6 text-center">
                    <button id="v2MoviesLoadMore" type="button" class="v2-btn-secondary" onclick="VantvApp.loadMoreMovies()">載入更多電影</button>
                </div>
            </div>
        `;
    }

    async function loadMoviesView(append = false) {
        if (!append) {
            renderMoviesShell();
            moviesState.page = 1;
            moviesState.items = [];
        }
        moviesState.loading = true;
        const loadMoreBtn = document.getElementById('v2MoviesLoadMore');
        if (loadMoreBtn) loadMoreBtn.textContent = '載入中...';

        const pagesToFetch = append ? [moviesState.page] : [1, 2];
        const fetchedVod = await window.VantvData.fetchVodMultiPage({ mediaType: 'movie', pages: pagesToFetch, maxSources: 2 });

        // If user filters by Douban-friendly rating/country/year/genre and VOD pool is sparse, enrich with real Douban movies
        let extraDouban = [];
        const hasRichFilter = moviesState.country || moviesState.year || moviesState.genre || moviesState.minRating || moviesState.sort === 'rating';
        if (hasRichFilter && !append) {
            const cCfg = window.VantvData.COUNTRIES.find(c => c.slug === moviesState.country);
            const yCfg = window.VantvData.YEAR_OPTIONS.find(y => y.value === moviesState.year);
            const gCfg = window.VantvData.GENRE_LIST.find(g => g.label === moviesState.genre);
            const dSort = moviesState.sort === 'rating' ? 'S' : (moviesState.sort === 'view_count' ? 'T' : 'R');
            extraDouban = await window.VantvData.fetchDoubanFeed({
                tags: '电影',
                countries: cCfg ? cCfg.doubanCountry : '',
                year_range: yCfg && yCfg.range ? yCfg.range : '',
                genres: gCfg ? gCfg.match[0] : '',
                sort: dSort,
                mediaTypeHint: 'movie',
                countryHint: cCfg ? cCfg.name : '',
                genreHint: moviesState.genre
            });
        }

        const dedup = new Map();
        for (const item of [...moviesState.items, ...fetchedVod, ...extraDouban]) {
            if (item.media_type !== 'movie') continue; // Strictly exclude TV series!
            const key = item.title.toLowerCase();
            if (!dedup.has(key) || (dedup.get(key).provider === 'douban' && item.provider === 'vod')) {
                dedup.set(key, item);
            }
        }
        moviesState.items = Array.from(dedup.values());
        moviesState.page = append ? moviesState.page + 1 : 3;
        moviesState.loading = false;

        renderMoviesGrid();
    }

    function renderMoviesGrid() {
        const grid = document.getElementById('v2MoviesGrid');
        const countEl = document.getElementById('v2MoviesCount');
        const loadMoreBtn = document.getElementById('v2MoviesLoadMore');
        if (!grid) return;

        let list = moviesState.items.filter(item => {
            if (item.media_type !== 'movie') return false;
            if (!window.VantvData.matchesCountry(item, moviesState.country)) return false;
            if (!window.VantvData.matchesYear(item, moviesState.year)) return false;
            if (!window.VantvData.matchesGenre(item, moviesState.genre)) return false;
            if (moviesState.minRating && (!item.rating || item.rating < parseFloat(moviesState.minRating))) return false;
            if (moviesState.actor && !foldText((item.actors || []).join(' ')).includes(foldText(moviesState.actor.trim()))) return false;
            if (moviesState.director && !foldText((item.directors || []).join(' ')).includes(foldText(moviesState.director.trim()))) return false;
            return true;
        });

        list = window.VantvData.sortMediaItems(list, moviesState.sort);
        if (countEl) countEl.textContent = `共 ${list.length} 部電影`;
        if (loadMoreBtn) loadMoreBtn.textContent = '載入更多電影';

        grid.innerHTML = list.length > 0
            ? list.map(i => renderMediaCard(i, { showPublishDate: moviesState.sort === 'published_at' })).join('')
            : `<div class="v2-empty-state col-span-full">目前篩選條件下沒有符合的電影，請嘗試放寬條件或點「載入更多電影」。</div>`;
    }

    function updateMovieFilter(key, val) {
        moviesState[key] = val;
        if (['country', 'year', 'genre', 'minRating', 'sort'].includes(key)) {
            loadMoviesView(false);
        } else {
            renderMoviesGrid();
        }
    }

    function resetMovieFilters() {
        moviesState.country = '';
        moviesState.year = '';
        moviesState.genre = '';
        moviesState.minRating = '';
        moviesState.actor = '';
        moviesState.director = '';
        moviesState.sort = 'published_at';
        loadMoviesView(false);
    }

    // =========================================================================
    // 3. SERIES PAGE (/series) — Series ONLY, default latest_episode_at DESC
    // =========================================================================
    function renderSeriesShell() {
        const root = document.getElementById('v2AppRoot');
        if (!root) return;
        const platforms = window.VantvData.SERIES_PLATFORMS || [];
        const activePlatform = platforms.find(p => p.slug === seriesState.platform);
        const headingSuffix = activePlatform && activePlatform.slug ? ` · ${activePlatform.label}` : '';

        root.innerHTML = `
            <div class="v2-container py-6">
                <div class="v2-section-header">
                    <h1 class="v2-section-title" style="font-size:22px;">電視劇探索${esc(headingSuffix)}</h1>
                    <span id="v2SeriesCount" class="text-xs text-slate-400">載入中...</span>
                </div>

                <div class="v2-filter-panel">
                    <div class="v2-filter-row">
                        <span class="v2-filter-label">播放平台</span>
                        <div class="v2-tabs">
                            ${platforms.map(p => `
                                <button type="button" class="v2-tab ${seriesState.platform === p.slug ? 'active' : ''}" onclick="VantvApp.updateSeriesFilter('platform', '${p.slug}')">${esc(p.label)}</button>
                            `).join('')}
                        </div>
                    </div>

                    <div class="v2-filter-row">
                        <span class="v2-filter-label">國家地區</span>
                        <select class="v2-select" onchange="VantvApp.updateSeriesFilter('country', this.value)">
                            <option value="">全部國家</option>
                            ${window.VantvData.COUNTRIES.map(c => `<option value="${c.slug}" ${seriesState.country === c.slug ? 'selected' : ''}>${c.flag} ${esc(c.name)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">年份</span>
                        <select class="v2-select" onchange="VantvApp.updateSeriesFilter('year', this.value)">
                            ${window.VantvData.YEAR_OPTIONS.map(y => `<option value="${y.value}" ${seriesState.year === y.value ? 'selected' : ''}>${esc(y.label)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">類型</span>
                        <select class="v2-select" onchange="VantvApp.updateSeriesFilter('genre', this.value)">
                            <option value="">全部類型</option>
                            ${window.VantvData.GENRE_LIST.map(g => `<option value="${esc(g.label)}" ${seriesState.genre === g.label ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">最低評分</span>
                        <select class="v2-select" onchange="VantvApp.updateSeriesFilter('minRating', this.value)">
                            <option value="">不限評分</option>
                            <option value="8" ${seriesState.minRating === '8' ? 'selected' : ''}>8.0 分以上</option>
                            <option value="7" ${seriesState.minRating === '7' ? 'selected' : ''}>7.0 分以上</option>
                            <option value="6" ${seriesState.minRating === '6' ? 'selected' : ''}>6.0 分以上</option>
                        </select>
                    </div>

                    <div class="v2-filter-row">
                        <span class="v2-filter-label">播出狀態</span>
                        <div class="v2-tabs">
                            ${seriesState.platform ? `
                                <button type="button" class="v2-tab opacity-45 cursor-not-allowed" disabled title="豆瓣平台清單未提供播出狀態">全部</button>
                                <button type="button" class="v2-tab opacity-45 cursor-not-allowed" disabled title="豆瓣平台清單未提供播出狀態">連載中</button>
                                <button type="button" class="v2-tab opacity-45 cursor-not-allowed" disabled title="豆瓣平台清單未提供播出狀態">已完結</button>
                                <span class="text-xs text-slate-400 self-center ml-1">（平台模式不支援播出狀態篩選）</span>
                            ` : `
                                <button type="button" class="v2-tab ${seriesState.seriesStatus === '' ? 'active' : ''}" onclick="VantvApp.updateSeriesFilter('seriesStatus', '')">全部</button>
                                <button type="button" class="v2-tab ${seriesState.seriesStatus === 'ongoing' ? 'active' : ''}" onclick="VantvApp.updateSeriesFilter('seriesStatus', 'ongoing')">連載中</button>
                                <button type="button" class="v2-tab ${seriesState.seriesStatus === 'completed' ? 'active' : ''}" onclick="VantvApp.updateSeriesFilter('seriesStatus', 'completed')">已完結</button>
                            `}
                        </div>

                        <span class="v2-filter-label ml-auto">排序方式</span>
                        <select class="v2-select" onchange="VantvApp.updateSeriesFilter('sort', this.value)">
                            ${seriesState.platform ? `
                                <option value="popular" ${seriesState.sort === 'popular' ? 'selected' : ''}>熱門</option>
                                <option value="rating" ${seriesState.sort === 'rating' ? 'selected' : ''}>評分最高</option>
                                <option value="release_date" ${seriesState.sort === 'release_date' ? 'selected' : ''}>最新上映</option>
                            ` : `
                                <option value="latest_episode_at" ${seriesState.sort === 'latest_episode_at' ? 'selected' : ''}>最新更新</option>
                                <option value="published_at" ${seriesState.sort === 'published_at' ? 'selected' : ''}>最新上架</option>
                                <option value="release_date" ${seriesState.sort === 'release_date' ? 'selected' : ''}>最新上映</option>
                                <option value="rating" ${seriesState.sort === 'rating' ? 'selected' : ''}>評分最高</option>
                                <option value="view_count" ${seriesState.sort === 'view_count' ? 'selected' : ''}>觀看次數最多</option>
                            `}
                        </select>

                        <button type="button" class="v2-tab" onclick="VantvApp.resetSeriesFilters()">清除篩選</button>
                    </div>
                </div>

                ${seriesState.platform ? `<p class="mb-4 text-xs text-slate-400">分類依據豆瓣標籤，不代表該平台在台灣可看；實際播放來自影視站。</p>` : ''}
                <div id="v2SeriesNotice" class="hidden mb-4 px-3.5 py-2.5 rounded-xl bg-sky-950/40 border border-sky-500/30 text-xs text-sky-200"></div>
                <div id="v2SeriesGrid" class="v2-poster-grid">${renderSkeletonCards(12)}</div>
                <div class="mt-6 text-center">
                    <button id="v2SeriesLoadMore" type="button" class="v2-btn-secondary" onclick="VantvApp.loadMoreSeries()">載入更多電視劇</button>
                </div>
            </div>
        `;
    }

    function syncSeriesSortForMode() {
        if (seriesState.platform) {
            seriesState.seriesStatus = '';
            if (!['popular', 'rating', 'release_date'].includes(seriesState.sort)) {
                seriesState.sort = 'popular';
            }
        } else if (seriesState.sort === 'popular') {
            seriesState.sort = 'latest_episode_at';
        }
    }

    async function loadSeriesView(append = false) {
        if (!append) {
            syncSeriesSortForMode();
            seriesState.seq = (seriesState.seq || 0) + 1;
            renderSeriesShell();
            seriesState.page = 1;
            seriesState.start = 0;
            seriesState.recentStart = 0;
            seriesState.recentDone = false;
            seriesState.allStart = 0;
            seriesState.allDone = false;
            seriesState.items = [];
        } else if (seriesState.loading) {
            return;
        }
        const seq = seriesState.seq;
        seriesState.loading = true;
        seriesState.errorType = '';
        seriesState.errorMsg = '';
        const loadMoreBtn = document.getElementById('v2SeriesLoadMore');
        if (loadMoreBtn) {
            loadMoreBtn.textContent = '載入中...';
            loadMoreBtn.disabled = true;
        }

        const platforms = window.VantvData.SERIES_PLATFORMS || [];
        const platformCfg = platforms.find(p => p.slug === seriesState.platform);
        const cCfg = window.VantvData.COUNTRIES.find(c => c.slug === seriesState.country);
        const yCfg = window.VantvData.YEAR_OPTIONS.find(y => y.value === seriesState.year);
        const gCfg = window.VantvData.GENRE_LIST.find(g => g.label === seriesState.genre);
        const ratingRange = seriesState.minRating ? `${seriesState.minRating},10` : '0,10';

        let fetchedVod = [];
        let extraDouban = [];

        if (platformCfg && platformCfg.doubanTag) {
            const currentYear = new Date().getFullYear();
            const isRecentSort = seriesState.sort === 'popular';
            const dSort = seriesState.sort === 'rating'
                ? 'S'
                : (seriesState.sort === 'release_date' ? 'R' : 'T');
            const useTwoStage = !(yCfg && yCfg.range) && isRecentSort;
            const fetchPlatformBatch = (yearRange, startOffset) => window.VantvData.fetchDoubanFeed({
                tags: `电视剧,${platformCfg.doubanTag}`,
                countries: cCfg ? cCfg.doubanCountry : '',
                year_range: yearRange,
                genres: gCfg ? gCfg.match[0] : '',
                sort: dSort,
                range: ratingRange,
                start: startOffset,
                mediaTypeHint: 'series',
                countryHint: cCfg ? cCfg.name : '',
                genreHint: seriesState.genre,
                platformHint: platformCfg.shortLabel
            });
            const recordBatchFailure = (batch) => {
                if (!batch || !batch.doubanStatus || batch.doubanStatus === 'ok') return false;
                seriesState.errorType = batch.doubanStatus;
                seriesState.errorMsg = batch.doubanErrorMsg || '資料讀取失敗，請稍後重試。';
                return true;
            };

            if (useTwoStage) {
                const recentRange = `${currentYear - 1},${currentYear}`;
                if (!seriesState.recentDone) {
                    const recentBatch = await fetchPlatformBatch(recentRange, seriesState.recentStart);
                    if (seq !== seriesState.seq || currentRoute.page !== 'series') return;
                    if (!recordBatchFailure(recentBatch)) {
                        seriesState.recentStart += 20;
                        if (recentBatch.length < 20) {
                            seriesState.recentDone = true;
                        }
                        extraDouban = [...recentBatch];

                        // 第一頁不足 10 筆時先補全部年份第一批，並把該段起點移至 20
                        if (!append && recentBatch.length < 10) {
                            const broader = await fetchPlatformBatch('', seriesState.allStart);
                            if (seq !== seriesState.seq || currentRoute.page !== 'series') return;
                            if (!recordBatchFailure(broader)) {
                                seriesState.allStart += 20;
                                if (broader.length < 20) {
                                    seriesState.allDone = true;
                                }
                                extraDouban.push(...broader);
                            }
                        }
                    }
                } else if (!seriesState.allDone) {
                    const allBatch = await fetchPlatformBatch('', seriesState.allStart);
                    if (seq !== seriesState.seq || currentRoute.page !== 'series') return;
                    if (!recordBatchFailure(allBatch)) {
                        seriesState.allStart += 20;
                        if (allBatch.length < 20) {
                            seriesState.allDone = true;
                        }
                        extraDouban = [...allBatch];
                    }
                }
            } else {
                seriesState.recentDone = true;
                if (!seriesState.allDone) {
                    const singleBatch = await fetchPlatformBatch(yCfg && yCfg.range ? yCfg.range : '', seriesState.allStart);
                    if (seq !== seriesState.seq || currentRoute.page !== 'series') return;
                    if (!recordBatchFailure(singleBatch)) {
                        seriesState.allStart += 20;
                        if (singleBatch.length < 20) {
                            seriesState.allDone = true;
                        }
                        extraDouban = [...singleBatch];
                    }
                }
            }
            seriesState.start = seriesState.allStart;
        } else {
            const pagesToFetch = append ? [seriesState.page] : [1, 2];
            fetchedVod = await window.VantvData.fetchVodMultiPage({ mediaType: 'series', pages: pagesToFetch, maxSources: 2 });
            if (seq !== seriesState.seq || currentRoute.page !== 'series') return;

            const hasRichFilter = seriesState.country || seriesState.year || seriesState.genre || seriesState.minRating || seriesState.sort === 'rating';
            if (hasRichFilter && !append) {
                const dSort = seriesState.sort === 'rating' ? 'S' : (seriesState.sort === 'view_count' ? 'T' : 'R');
                extraDouban = await window.VantvData.fetchDoubanFeed({
                    tags: '电视剧',
                    countries: cCfg ? cCfg.doubanCountry : '',
                    year_range: yCfg && yCfg.range ? yCfg.range : '',
                    genres: gCfg ? gCfg.match[0] : '',
                    sort: dSort,
                    range: ratingRange,
                    mediaTypeHint: 'series',
                    countryHint: cCfg ? cCfg.name : '',
                    genreHint: seriesState.genre
                });
                if (seq !== seriesState.seq || currentRoute.page !== 'series') return;
            }
            seriesState.page = append ? seriesState.page + 1 : 3;
        }

        if (seq !== seriesState.seq || currentRoute.page !== 'series') return;

        const dedup = new Map();
        for (const item of [...seriesState.items, ...fetchedVod, ...extraDouban]) {
            if (item.media_type !== 'series') continue; // Strictly exclude movies!
            const key = item.title.toLowerCase();
            if (!dedup.has(key) || (dedup.get(key).provider === 'douban' && item.provider === 'vod')) {
                dedup.set(key, item);
            }
        }
        seriesState.items = Array.from(dedup.values());
        seriesState.loading = false;

        renderSeriesGrid();
    }

    function renderSeriesGrid() {
        const grid = document.getElementById('v2SeriesGrid');
        const countEl = document.getElementById('v2SeriesCount');
        const loadMoreBtn = document.getElementById('v2SeriesLoadMore');
        const noticeEl = document.getElementById('v2SeriesNotice');
        if (!grid) return;

        let list = seriesState.items.filter(item => {
            if (item.media_type !== 'series') return false;
            if (!window.VantvData.matchesCountry(item, seriesState.country)) return false;
            if (!window.VantvData.matchesYear(item, seriesState.year)) return false;
            if (!window.VantvData.matchesGenre(item, seriesState.genre)) return false;
            if (seriesState.minRating && (!item.rating || item.rating < parseFloat(seriesState.minRating))) return false;
            if (!seriesState.platform && seriesState.seriesStatus) {
                if (!item.series_status || item.series_status !== seriesState.seriesStatus) return false;
            }
            return true;
        });

        // Preserve Douban platform native sort order unless sorting explicitly by rating
        if (!seriesState.platform || seriesState.sort === 'rating') {
            list = window.VantvData.sortMediaItems(list, seriesState.sort);
        }

        if (noticeEl) {
            if (seriesState.errorType === 'error' && list.length > 0) {
                noticeEl.innerHTML = `讀取更多資料失敗：${esc(seriesState.errorMsg || '請稍後重試')} <button type="button" class="ml-2 underline text-sky-300 font-semibold" onclick="VantvApp.retrySeriesLoad()">重試</button>`;
                noticeEl.classList.remove('hidden');
            } else {
                noticeEl.classList.add('hidden');
            }
        }

        if (countEl) {
            if (list.length === 0 && seriesState.errorType === 'disabled') {
                countEl.textContent = '豆瓣輔助未開啟';
            } else if (list.length === 0 && seriesState.errorType === 'error') {
                countEl.textContent = '讀取失敗';
            } else {
                countEl.textContent = `共 ${list.length} 部電視劇`;
            }
        }

        if (loadMoreBtn) {
            const isPlatformExhausted = !!(seriesState.platform && seriesState.recentDone && seriesState.allDone);
            if (list.length === 0 && (seriesState.errorType === 'disabled' || seriesState.errorType === 'error')) {
                loadMoreBtn.classList.add('hidden');
            } else {
                loadMoreBtn.classList.remove('hidden');
                if (seriesState.errorType === 'error') {
                    loadMoreBtn.textContent = '讀取失敗，點此重試';
                    loadMoreBtn.disabled = false;
                } else {
                    loadMoreBtn.textContent = isPlatformExhausted ? '已顯示全部電視劇' : '載入更多電視劇';
                    loadMoreBtn.disabled = isPlatformExhausted;
                }
            }
        }

        if (list.length > 0) {
            grid.innerHTML = list.map(i => renderMediaCard(i, { showSeriesStatus: true })).join('');
        } else if (seriesState.errorType === 'disabled') {
            grid.innerHTML = `
                <div class="v2-empty-state col-span-full">
                    <p class="text-base font-medium text-slate-200 mb-1">豆瓣推薦輔助尚未開啟</p>
                    <p class="text-sm text-slate-400 mb-4">播放平台分類依賴豆瓣標籤資料，請先至設定頁開啟「豆瓣推薦資料輔助」。</p>
                    <button type="button" class="v2-btn-primary" onclick="VantvApp.navigate('settings')">前往設定開啟</button>
                </div>
            `;
        } else if (seriesState.errorType === 'error') {
            grid.innerHTML = `
                <div class="v2-empty-state col-span-full">
                    <p class="text-base font-medium text-red-300 mb-1">平台資料讀取失敗</p>
                    <p class="text-sm text-slate-400 mb-4">${esc(seriesState.errorMsg || '無法取得豆瓣資料，請檢查網路或稍後重試。')}</p>
                    <button type="button" class="v2-btn-primary" onclick="VantvApp.retrySeriesLoad()">重試</button>
                </div>
            `;
        } else {
            grid.innerHTML = `<div class="v2-empty-state col-span-full">沒有符合條件的電視劇，請嘗試放寬篩選條件或切換其他平台。</div>`;
        }
    }

    function updateSeriesFilter(key, val) {
        seriesState[key] = val;
        if (key === 'platform') {
            try {
                const target = buildPath('series', '', val ? { platform: val } : {});
                window.history.replaceState({ page: 'series', param: '', queryObj: val ? { platform: val } : {} }, '', isTauriWebView() ? `#${target}` : target);
            } catch (_) { /* ignore */ }
        }
        loadSeriesView(false);
    }

    function resetSeriesFilters() {
        seriesState.platform = '';
        seriesState.country = '';
        seriesState.year = '';
        seriesState.genre = '';
        seriesState.minRating = '';
        seriesState.seriesStatus = '';
        seriesState.sort = 'latest_episode_at';
        try {
            const target = buildPath('series', '', {});
            window.history.replaceState({ page: 'series', param: '', queryObj: {} }, '', isTauriWebView() ? `#${target}` : target);
        } catch (_) { /* ignore */ }
        loadSeriesView(false);
    }

    // =========================================================================
    // 4. ANIME (/anime) & DOCUMENTARY (/documentary)
    // =========================================================================
    async function loadAnimeView(append = false) {
        const root = document.getElementById('v2AppRoot');
        if (!root) return;
        if (!append) {
            animeState.page = 1;
            animeState.items = [];
            root.innerHTML = `
                <div class="v2-container py-6">
                    <div class="v2-section-header">
                        <h1 class="v2-section-title" style="font-size:22px;">動漫專區</h1>
                        <span id="v2AnimeCount" class="text-xs text-slate-400">載入中...</span>
                    </div>
                    <div class="v2-filter-panel">
                        <div class="v2-filter-row">
                            <span class="v2-filter-label">動漫分類</span>
                            <div class="v2-tabs">
                                <button type="button" class="v2-tab ${animeState.tab === 'all' ? 'active' : ''}" onclick="VantvApp.setAnimeTab('all')">全部動漫</button>
                                <button type="button" class="v2-tab ${animeState.tab === 'anime_movie' ? 'active' : ''}" onclick="VantvApp.setAnimeTab('anime_movie')">動畫電影</button>
                                <button type="button" class="v2-tab ${animeState.tab === 'anime_series' ? 'active' : ''}" onclick="VantvApp.setAnimeTab('anime_series')">動畫影集</button>
                                <button type="button" class="v2-tab ${animeState.tab === 'latest' ? 'active' : ''}" onclick="VantvApp.setAnimeTab('latest')">最新動漫</button>
                                <button type="button" class="v2-tab ${animeState.tab === 'hot' ? 'active' : ''}" onclick="VantvApp.setAnimeTab('hot')">熱門動漫</button>
                            </div>
                        </div>
                    </div>
                    <div id="v2AnimeGrid" class="v2-poster-grid">${renderSkeletonCards(12)}</div>
                    <div class="mt-6 text-center">
                        <button type="button" class="v2-btn-secondary" onclick="VantvApp.loadAnimeView(true)">載入更多動漫</button>
                    </div>
                </div>
            `;
        }

        const vodAnime = await window.VantvData.fetchVodMultiPage({ mediaType: 'anime', pages: append ? [animeState.page] : [1, 2], maxSources: 2 });
        let doubanAnime = [];
        if (!append && (animeState.tab === 'hot' || animeState.tab === 'anime_movie')) {
            doubanAnime = await window.VantvData.fetchDoubanFeed({
                tags: animeState.tab === 'anime_movie' ? '电影' : '动画',
                genres: animeState.tab === 'anime_movie' ? '动画' : '',
                sort: animeState.tab === 'hot' ? 'T' : 'R',
                mediaTypeHint: 'anime'
            });
        }
        // 記住豆瓣熱度名次；載入更多時沿用
        if (!append) {
            animeState.hotRank = new Map(animeState.tab === 'hot'
                ? doubanAnime.map((it, i) => [it.title.toLowerCase(), i])
                : []);
        }
        const dedup = new Map();
        for (const it of [...animeState.items, ...vodAnime, ...doubanAnime]) {
            const k = it.title.toLowerCase();
            if (!dedup.has(k)) dedup.set(k, it);
        }
        animeState.items = Array.from(dedup.values());
        animeState.page = append ? animeState.page + 1 : 3;

        let filtered = animeState.items;
        if (animeState.tab === 'anime_movie') {
            filtered = filtered.filter(i => i.provider === 'douban' || window.VantvData.detectAnimeSubType(i) === 'anime_movie');
        } else if (animeState.tab === 'anime_series') {
            filtered = filtered.filter(i => window.VantvData.detectAnimeSubType(i) === 'anime_series');
        } else if (animeState.tab === 'hot') {
            // 上榜的依名次排前面，其餘維持原順序
            const rank = it => animeState.hotRank.get(it.title.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
            filtered = [...filtered].sort((a, b) => rank(a) - rank(b));
        } else if (animeState.tab === 'latest') {
            filtered = window.VantvData.sortMediaItems(filtered, 'published_at');
        }

        const grid = document.getElementById('v2AnimeGrid');
        const countEl = document.getElementById('v2AnimeCount');
        if (countEl) countEl.textContent = `共 ${filtered.length} 部作品`;
        if (grid) {
            grid.innerHTML = filtered.length > 0
                ? filtered.map(i => renderMediaCard(i, { showSeriesStatus: true })).join('')
                : `<div class="v2-empty-state col-span-full">暫無符合條件的動漫作品</div>`;
        }
    }

    function setAnimeTab(tab) {
        animeState.tab = tab;
        loadAnimeView(false);
    }

    async function loadDocumentaryView(append = false) {
        const root = document.getElementById('v2AppRoot');
        if (!root) return;
        if (!append) {
            docState.page = 1;
            docState.items = [];
            root.innerHTML = `
                <div class="v2-container py-6">
                    <div class="v2-section-header">
                        <h1 class="v2-section-title" style="font-size:22px;">紀錄片專區</h1>
                        <span id="v2DocCount" class="text-xs text-slate-400">載入中...</span>
                    </div>
                    <div id="v2DocGrid" class="v2-poster-grid">${renderSkeletonCards(12)}</div>
                    <div class="mt-6 text-center">
                        <button type="button" class="v2-btn-secondary" onclick="VantvApp.loadDocumentaryView(true)">載入更多紀錄片</button>
                    </div>
                </div>
            `;
        }

        const vodDocs = await window.VantvData.fetchVodMultiPage({ mediaType: 'documentary', pages: append ? [docState.page] : [1, 2], maxSources: 2 });
        const doubanDocs = !append
            ? await window.VantvData.fetchDoubanFeed({ tags: '纪录片', sort: 'R', mediaTypeHint: 'documentary' })
            : [];
        const dedup = new Map();
        for (const it of [...docState.items, ...vodDocs, ...doubanDocs]) {
            const k = it.title.toLowerCase();
            if (!dedup.has(k)) dedup.set(k, it);
        }
        docState.items = Array.from(dedup.values());
        docState.page = append ? docState.page + 1 : 3;

        const sorted = window.VantvData.sortMediaItems(docState.items, 'published_at');
        const grid = document.getElementById('v2DocGrid');
        const countEl = document.getElementById('v2DocCount');
        if (countEl) countEl.textContent = `共 ${sorted.length} 部紀錄片`;
        if (grid) {
            grid.innerHTML = sorted.length > 0
                ? sorted.map(i => renderMediaCard(i)).join('')
                : `<div class="v2-empty-state col-span-full">暫無紀錄片資料</div>`;
        }
    }

    // =========================================================================
    // 4B. VARIETY PAGE (/variety) — 綜藝專區
    // =========================================================================
    function renderVarietyShell() {
        const root = document.getElementById('v2AppRoot');
        if (!root) return;
        root.innerHTML = `
            <div class="v2-container py-6">
                <div class="v2-section-header">
                    <h1 class="v2-section-title" style="font-size:22px;">綜藝專區</h1>
                    <span id="v2VarietyCount" class="text-xs text-slate-400">載入中...</span>
                </div>

                <div class="v2-filter-panel">
                    <div class="v2-filter-row">
                        <span class="v2-filter-label">國家地區</span>
                        <select class="v2-select" onchange="VantvApp.updateVarietyFilter('country', this.value)">
                            <option value="">全部國家</option>
                            ${window.VantvData.COUNTRIES.map(c => `<option value="${c.slug}" ${varietyState.country === c.slug ? 'selected' : ''}>${c.flag} ${esc(c.name)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">年份</span>
                        <select class="v2-select" onchange="VantvApp.updateVarietyFilter('year', this.value)">
                            ${window.VantvData.YEAR_OPTIONS.map(y => `<option value="${y.value}" ${varietyState.year === y.value ? 'selected' : ''}>${esc(y.label)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">排序方式</span>
                        <select class="v2-select" onchange="VantvApp.updateVarietyFilter('sort', this.value)">
                            <option value="published_at" ${varietyState.sort === 'published_at' ? 'selected' : ''}>最新上架</option>
                            <option value="release_date" ${varietyState.sort === 'release_date' ? 'selected' : ''}>最新上映</option>
                            <option value="rating" ${varietyState.sort === 'rating' ? 'selected' : ''}>評分最高</option>
                        </select>

                        <button type="button" class="v2-tab" onclick="VantvApp.resetVarietyFilters()">清除篩選</button>
                    </div>
                </div>

                <div id="v2VarietyGrid" class="v2-poster-grid">${renderSkeletonCards(12)}</div>
                <div class="mt-6 text-center">
                    <button id="v2VarietyLoadMore" type="button" class="v2-btn-secondary" onclick="VantvApp.loadMoreVariety()">載入更多綜藝</button>
                </div>
            </div>
        `;
    }

    async function loadVarietyView(append = false) {
        if (!append) {
            varietyState.seq = (varietyState.seq || 0) + 1;
            renderVarietyShell();
            varietyState.page = 1;
            varietyState.items = [];
        } else if (varietyState.loading) {
            return;
        }
        const seq = varietyState.seq;
        varietyState.loading = true;
        const loadMoreBtn = document.getElementById('v2VarietyLoadMore');
        if (loadMoreBtn) {
            loadMoreBtn.textContent = '載入中...';
            loadMoreBtn.disabled = true;
        }

        const cCfg = window.VantvData.COUNTRIES.find(c => c.slug === varietyState.country);
        const yCfg = window.VantvData.YEAR_OPTIONS.find(y => y.value === varietyState.year);
        const pagesToFetch = append ? [varietyState.page] : [1, 2];

        const vodItems = await window.VantvData.fetchVodMultiPage({ mediaType: 'variety', pages: pagesToFetch, maxSources: 2 });
        if (seq !== varietyState.seq || currentRoute.page !== 'variety') return;

        let doubanItems = [];
        if (!append && (varietyState.country || varietyState.year || varietyState.sort === 'rating' || vodItems.length < 8)) {
            const dSort = varietyState.sort === 'rating' ? 'S' : (varietyState.sort === 'release_date' ? 'R' : 'T');
            doubanItems = await window.VantvData.fetchDoubanFeed({
                tags: '综艺',
                countries: cCfg ? cCfg.doubanCountry : '',
                year_range: yCfg && yCfg.range ? yCfg.range : '',
                sort: dSort,
                mediaTypeHint: 'variety',
                countryHint: cCfg ? cCfg.name : ''
            });
            if (seq !== varietyState.seq || currentRoute.page !== 'variety') return;
        }

        const dedup = new Map();
        for (const it of [...varietyState.items, ...vodItems, ...doubanItems]) {
            if (it.media_type !== 'variety') continue;
            const k = (it.title || '').toLowerCase();
            if (!dedup.has(k) || (dedup.get(k).provider === 'douban' && it.provider === 'vod')) {
                dedup.set(k, it);
            }
        }
        varietyState.items = Array.from(dedup.values());
        varietyState.page = append ? varietyState.page + 1 : 3;
        varietyState.loading = false;

        renderVarietyGrid();
    }

    function renderVarietyGrid() {
        const grid = document.getElementById('v2VarietyGrid');
        const countEl = document.getElementById('v2VarietyCount');
        const loadMoreBtn = document.getElementById('v2VarietyLoadMore');
        if (!grid) return;

        let list = varietyState.items.filter(item => {
            if (item.media_type !== 'variety') return false;
            if (!window.VantvData.matchesCountry(item, varietyState.country)) return false;
            if (!window.VantvData.matchesYear(item, varietyState.year)) return false;
            return true;
        });

        list = window.VantvData.sortMediaItems(list, varietyState.sort);
        if (countEl) countEl.textContent = `共 ${list.length} 部綜藝`;
        if (loadMoreBtn) {
            loadMoreBtn.textContent = '載入更多綜藝';
            loadMoreBtn.disabled = false;
        }

        grid.innerHTML = list.length > 0
            ? list.map(i => renderMediaCard(i, { showPublishDate: varietyState.sort === 'published_at' })).join('')
            : `<div class="v2-empty-state col-span-full">目前篩選條件下沒有符合的綜藝節目，請嘗試放寬條件或點「載入更多綜藝」。</div>`;
    }

    function updateVarietyFilter(key, val) {
        varietyState[key] = val;
        loadVarietyView(false);
    }

    function resetVarietyFilters() {
        varietyState.country = '';
        varietyState.year = '';
        varietyState.sort = 'published_at';
        loadVarietyView(false);
    }

    // =========================================================================
    // 5. COUNTRY SYSTEM (/country and /country/:slug)
    // =========================================================================
    async function loadCountryView(slug) {
        const root = document.getElementById('v2AppRoot');
        if (!root) return;

        const activeSlug = slug || '';
        const selectedCfg = window.VantvData.COUNTRIES.find(c => c.slug === activeSlug) || null;

        if (!selectedCfg) {
            // Country Hub (/country)
            root.innerHTML = `
                <div class="v2-container py-6">
                    <div class="v2-section-header">
                        <h1 class="v2-section-title" style="font-size:22px;">國家地區專區</h1>
                        <span class="text-xs text-slate-400">選擇國家交叉篩選電影、電視劇與動漫</span>
                    </div>
                    <div class="v2-country-grid" style="margin-top:16px;">
                        ${window.VantvData.COUNTRIES.map(c => `
                            <button type="button" class="v2-country-card" style="padding:24px 12px;" onclick="VantvApp.navigate('country', '${c.slug}')">
                                <span class="v2-country-flag" style="font-size:32px;">${c.flag}</span>
                                <span class="v2-country-name" style="font-size:15px;">${esc(c.name)}</span>
                            </button>
                        `).join('')}
                    </div>
                </div>
            `;
            return;
        }

        countryState.slug = selectedCfg.slug;

        root.innerHTML = `
            <div class="v2-container py-6">
                <div class="v2-section-header">
                    <h1 class="v2-section-title" style="font-size:22px;">${selectedCfg.flag} ${esc(selectedCfg.name)}影視專區</h1>
                    <button type="button" class="v2-more-link" onclick="VantvApp.navigate('country')">← 切換其他國家</button>
                </div>

                <!-- Quick country switcher bar -->
                <div class="v2-tabs mb-4">
                    ${window.VantvData.COUNTRIES.map(c => `
                        <button type="button" class="v2-tab ${c.slug === selectedCfg.slug ? 'active' : ''}" onclick="VantvApp.navigate('country', '${c.slug}')">${c.flag} ${esc(c.name)}</button>
                    `).join('')}
                </div>

                <!-- Cross-filters: 全部作品 / 電影 / 電視劇 / 動漫 + 年份 + 題材 + 排序 -->
                <div class="v2-filter-panel">
                    <div class="v2-filter-row">
                        <span class="v2-filter-label">作品類型</span>
                        <div class="v2-tabs">
                            <button type="button" class="v2-tab ${countryState.mediaType === 'all' ? 'active' : ''}" onclick="VantvApp.updateCountryFilter('mediaType', 'all')">全部作品</button>
                            <button type="button" class="v2-tab ${countryState.mediaType === 'movie' ? 'active' : ''}" onclick="VantvApp.updateCountryFilter('mediaType', 'movie')">電影</button>
                            <button type="button" class="v2-tab ${countryState.mediaType === 'series' ? 'active' : ''}" onclick="VantvApp.updateCountryFilter('mediaType', 'series')">電視劇</button>
                            <button type="button" class="v2-tab ${countryState.mediaType === 'variety' ? 'active' : ''}" onclick="VantvApp.updateCountryFilter('mediaType', 'variety')">綜藝</button>
                            <button type="button" class="v2-tab ${countryState.mediaType === 'anime' ? 'active' : ''}" onclick="VantvApp.updateCountryFilter('mediaType', 'anime')">動漫</button>
                        </div>
                    </div>
                    <div class="v2-filter-row">
                        <span class="v2-filter-label">年份篩選</span>
                        <select class="v2-select" onchange="VantvApp.updateCountryFilter('year', this.value)">
                            ${window.VantvData.YEAR_OPTIONS.map(y => `<option value="${y.value}" ${countryState.year === y.value ? 'selected' : ''}>${esc(y.label)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">題材篩選</span>
                        <select class="v2-select" onchange="VantvApp.updateCountryFilter('genre', this.value)">
                            <option value="">全部題材</option>
                            ${window.VantvData.GENRE_LIST.map(g => `<option value="${esc(g.label)}" ${countryState.genre === g.label ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">排序方式</span>
                        <select class="v2-select" onchange="VantvApp.updateCountryFilter('sort', this.value)">
                            <option value="published_at" ${countryState.sort === 'published_at' ? 'selected' : ''}>最新上架</option>
                            <option value="release_date" ${countryState.sort === 'release_date' ? 'selected' : ''}>最新上映</option>
                            <option value="rating" ${countryState.sort === 'rating' ? 'selected' : ''}>評分最高</option>
                        </select>
                        <span id="v2CountryCount" class="text-xs text-slate-400 ml-auto">載入中...</span>
                    </div>
                </div>

                <div id="v2CountryGrid" class="v2-poster-grid">${renderSkeletonCards(12)}</div>
            </div>
        `;

        // Fetch real VOD items + real Douban items for this country cross-filter
        const vodType = countryState.mediaType === 'all' ? 'all' : countryState.mediaType;
        const yCfg = window.VantvData.YEAR_OPTIONS.find(y => y.value === countryState.year);
        const gCfg = window.VantvData.GENRE_LIST.find(g => g.label === countryState.genre);
        const doubanTagMap = { all: '', movie: '电影', series: '电视剧', variety: '综艺', anime: '动画' };
        const dSort = countryState.sort === 'rating' ? 'S' : 'R';

        const [vodItems, doubanItems] = await Promise.all([
            window.VantvData.fetchVodMultiPage({ mediaType: vodType, pages: [1, 2, 3], maxSources: 2 }),
            selectedCfg.doubanCountry
                ? window.VantvData.fetchDoubanFeed({
                    tags: doubanTagMap[countryState.mediaType] || '',
                    countries: selectedCfg.doubanCountry,
                    year_range: yCfg && yCfg.range ? yCfg.range : '',
                    genres: gCfg ? gCfg.match[0] : '',
                    sort: dSort,
                    mediaTypeHint: countryState.mediaType === 'all' ? 'movie' : countryState.mediaType,
                    countryHint: selectedCfg.name,
                    genreHint: countryState.genre
                })
                : Promise.resolve([])
        ]);

        if (currentRoute.page !== 'country' || countryState.slug !== selectedCfg.slug) return;

        const filteredVod = vodItems.filter(item => {
            if (countryState.mediaType !== 'all' && item.media_type !== countryState.mediaType) return false;
            if (!window.VantvData.matchesCountry(item, selectedCfg.slug)) return false;
            if (!window.VantvData.matchesYear(item, countryState.year)) return false;
            if (!window.VantvData.matchesGenre(item, countryState.genre)) return false;
            return true;
        });

        const dedup = new Map();
        for (const it of [...filteredVod, ...doubanItems]) {
            const k = it.title.toLowerCase();
            if (!dedup.has(k)) dedup.set(k, it);
        }
        const sorted = window.VantvData.sortMediaItems(Array.from(dedup.values()), countryState.sort);

        const grid = document.getElementById('v2CountryGrid');
        const countEl = document.getElementById('v2CountryCount');
        if (countEl) countEl.textContent = `共 ${sorted.length} 部作品`;
        if (grid) {
            grid.innerHTML = sorted.length > 0
                ? sorted.map(i => renderMediaCard(i, { showPublishDate: countryState.sort === 'published_at' })).join('')
                : `<div class="v2-empty-state col-span-full">目前「${esc(selectedCfg.name)}」此交叉條件下暫無結果，請嘗試放寬年份或題材篩選。</div>`;
        }
    }

    function updateCountryFilter(key, val) {
        countryState[key] = val;
        loadCountryView(countryState.slug);
    }

    // =========================================================================
    // 6. RANKING PAGE (/ranking)
    // =========================================================================
    function renderRankingTopCard(item, rank) {
        registerItem(item);
        const safeId = esc(item.id);
        const safeTitle = esc(item.title);
        const safeTitleJs = String(item.title || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const safePoster = esc(item.poster_url || 'image/nomedia.png');
        const medalColors = [
            'bg-amber-500/20 text-amber-300 border-amber-400/50',
            'bg-slate-300/20 text-slate-200 border-slate-300/50',
            'bg-orange-500/20 text-orange-300 border-orange-400/50'
        ];
        const badgeCls = medalColors[rank - 1] || medalColors[2];
        const metaParts = [
            item.release_year ? `${item.release_year}` : '',
            item.country || '',
            mediaTypeLabel(item.media_type)
        ].filter(Boolean);

        return `
            <article class="p-3.5 rounded-2xl bg-[#0d1526] border border-slate-700/60 hover:border-sky-400/60 transition cursor-pointer flex gap-3.5 min-w-0"
                     onclick="VantvApp.openItem('${safeId}')">
                <div class="relative w-24 sm:w-28 aspect-[2/3] rounded-xl overflow-hidden bg-slate-900 flex-shrink-0 border border-slate-700/50">
                    <img src="${safePoster}" data-original-src="${safePoster}" alt="${safeTitle}" loading="lazy"
                         referrerpolicy="no-referrer-when-downgrade"
                         onerror="if(window.VanTVDownload){window.VanTVDownload.loadImageFallback(this, this.dataset.originalSrc);}else{this.onerror=null;this.src='image/nomedia.png';}"
                         class="w-full h-full object-cover">
                    <span class="absolute top-1.5 left-1.5 px-2 py-0.5 text-xs font-extrabold rounded-md border backdrop-blur-sm ${badgeCls}">#${rank}</span>
                </div>
                <div class="min-w-0 flex-1 flex flex-col justify-between gap-2">
                    <div class="min-w-0">
                        <h3 class="text-base font-bold text-slate-100 line-clamp-2 leading-snug" title="${safeTitle}">${safeTitle}</h3>
                        <div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                            ${item.rating ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold">★ ${item.rating}</span>` : ''}
                            ${metaParts.map(m => `<span class="text-slate-400">${esc(m)}</span>`).join('<span class="text-slate-600">·</span>')}
                        </div>
                        ${item.description ? `<p class="mt-1.5 text-xs text-slate-400 line-clamp-2 leading-relaxed">${esc(item.description)}</p>` : ''}
                    </div>
                    <div class="flex flex-wrap items-center gap-2 pt-1">
                        <button type="button" class="v2-btn-primary" style="padding:6px 12px;font-size:12px;"
                                onclick="event.stopPropagation(); VantvApp.navigate('search', '', { q: '${safeTitleJs}' })">
                            🔍 搜尋片源
                        </button>
                        <span class="text-[11px] text-slate-500 truncate">${esc(item.source_name || (item.provider === 'douban' ? '豆瓣' : '影視站'))}</span>
                    </div>
                </div>
            </article>
        `;
    }

    function renderRankingCompactRow(item, rank) {
        registerItem(item);
        const safeId = esc(item.id);
        const safeTitle = esc(item.title);
        const safeTitleJs = String(item.title || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const safePoster = esc(item.poster_url || 'image/nomedia.png');
        const subMeta = [
            item.release_year ? `${item.release_year}` : '',
            item.country || '',
            mediaTypeLabel(item.media_type),
            item.source_name || (item.provider === 'douban' ? '豆瓣' : '')
        ].filter(Boolean).join(' · ');

        return `
            <article class="p-2.5 rounded-xl bg-[#0d1526] border border-slate-800/80 hover:border-sky-400/50 transition cursor-pointer flex items-center gap-3 min-w-0"
                     onclick="VantvApp.openItem('${safeId}')">
                <span class="w-8 text-center text-sm font-bold text-slate-400 flex-shrink-0">#${rank}</span>
                <div class="w-11 h-16 rounded-lg overflow-hidden bg-slate-900 flex-shrink-0 border border-slate-700/40">
                    <img src="${safePoster}" data-original-src="${safePoster}" alt="${safeTitle}" loading="lazy"
                         referrerpolicy="no-referrer-when-downgrade"
                         onerror="if(window.VanTVDownload){window.VanTVDownload.loadImageFallback(this, this.dataset.originalSrc);}else{this.onerror=null;this.src='image/nomedia.png';}"
                         class="w-full h-full object-cover">
                </div>
                <div class="min-w-0 flex-1">
                    <h3 class="text-sm font-semibold text-slate-100 truncate" title="${safeTitle}">${safeTitle}</h3>
                    <div class="text-xs text-slate-400 truncate mt-1">${esc(subMeta)}</div>
                </div>
                <div class="flex items-center gap-2 flex-shrink-0">
                    ${item.rating ? `<span class="px-2 py-0.5 text-xs font-bold rounded bg-amber-500/15 text-amber-300">★ ${item.rating}</span>` : ''}
                    <button type="button" class="px-2.5 py-1 text-xs rounded-lg bg-[#13203b] hover:bg-blue-600/80 border border-slate-700 text-slate-200 transition"
                            onclick="event.stopPropagation(); VantvApp.navigate('search', '', { q: '${safeTitleJs}' })">
                        找片源
                    </button>
                </div>
            </article>
        `;
    }

    function renderRankingItemsLayout(items) {
        if (!Array.isArray(items) || items.length === 0) return '';
        const top3 = items.slice(0, 3);
        const rest = items.slice(3);
        return `
            <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                ${top3.map((it, idx) => renderRankingTopCard(it, idx + 1)).join('')}
            </div>
            ${rest.length > 0 ? `
                <div class="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                    ${rest.map((it, idx) => renderRankingCompactRow(it, idx + 4)).join('')}
                </div>
            ` : ''}
        `;
    }

    async function loadRankingView(append = false) {
        const root = document.getElementById('v2AppRoot');
        if (!root) return;

        rankingState.tab = normalizeRankingTab(rankingState.tab);
        rankingState.region = normalizeRankingRegion(rankingState.region);
        const currentYear = new Date().getFullYear();
        const rankTypes = window.VantvData.RANKING_TYPES || [];
        const rankRegions = window.VantvData.RANKING_REGIONS || [{ slug: '', label: '全部地區' }];
        const activeType = rankTypes.find(r => r.slug === rankingState.mediaType) || rankTypes[0] || { label: '全部綜合' };
        const yearDefaultLabel = rankingState.tab === 'weekly_hot'
            ? `預設（${currentYear - 1}-${currentYear} 近期熱門）`
            : (rankingState.tab === 'classic' ? '預設（1900-2019 經典片）' : '全部年份');

        if (!append) {
            rankingState.seq = (rankingState.seq || 0) + 1;
            rankingState.start = 0;
            rankingState.items = [];
            rankingState.errorType = '';
            rankingState.errorMsg = '';
            root.innerHTML = `
                <div class="v2-container py-6">
                    <div class="v2-section-header flex-wrap gap-2">
                        <div>
                            <h1 class="v2-section-title" style="font-size:22px;">影視排行榜 · ${esc(activeType.label)}</h1>
                            <p id="v2RankingMeta" class="text-xs text-slate-400 mt-1">正在讀取榜單資料...</p>
                        </div>
                        <span id="v2RankingCount" class="text-xs text-slate-400">載入中...</span>
                    </div>

                    <div class="v2-filter-panel">
                        <div class="v2-filter-row">
                            <span class="v2-filter-label">榜單類型</span>
                            <div class="v2-tabs">
                                ${rankTypes.map(rt => `
                                    <button type="button" class="v2-tab ${rankingState.mediaType === rt.slug ? 'active' : ''}" onclick="VantvApp.setRankingType('${rt.slug}')">${esc(rt.label)}</button>
                                `).join('')}
                            </div>
                        </div>
                        <div class="v2-filter-row">
                            <span class="v2-filter-label">排行依據</span>
                            <div class="v2-tabs">
                                <button type="button" class="v2-tab ${rankingState.tab === 'weekly_hot' ? 'active' : ''}" onclick="VantvApp.setRankingTab('weekly_hot')">近期熱門</button>
                                <button type="button" class="v2-tab ${rankingState.tab === 'top_rated' ? 'active' : ''}" onclick="VantvApp.setRankingTab('top_rated')">高分榜</button>
                                <button type="button" class="v2-tab ${rankingState.tab === 'classic' ? 'active' : ''}" onclick="VantvApp.setRankingTab('classic')">經典榜</button>
                            </div>

                            <span class="v2-filter-label ml-auto">年份</span>
                            <select class="v2-select" onchange="VantvApp.setRankingYear(this.value)">
                                <option value="" ${rankingState.year === '' ? 'selected' : ''}>${esc(yearDefaultLabel)}</option>
                                ${(window.VantvData.YEAR_OPTIONS || []).filter(y => y.value).map(y => `
                                    <option value="${y.value}" ${rankingState.year === y.value ? 'selected' : ''}>${esc(y.label)}</option>
                                `).join('')}
                            </select>
                        </div>
                        <div class="v2-filter-row">
                            <span class="v2-filter-label">地區篩選</span>
                            <div class="v2-tabs">
                                ${rankRegions.map(rg => `
                                    <button type="button" class="v2-tab ${rankingState.region === rg.slug ? 'active' : ''}" onclick="VantvApp.setRankingRegion('${rg.slug}')">${esc(rg.label)}</button>
                                `).join('')}
                            </div>
                        </div>
                    </div>

                    <div id="v2RankingNotice" class="hidden mb-4 px-3.5 py-2.5 rounded-xl bg-amber-950/40 border border-amber-500/30 text-xs text-amber-200"></div>
                    <div id="v2RankingGrid" class="space-y-5"><div class="v2-poster-grid">${renderSkeletonCards(9)}</div></div>
                    <div class="mt-6 text-center">
                        <button id="v2RankingLoadMore" type="button" class="v2-btn-secondary" onclick="VantvApp.loadMoreRanking()">載入更多排行</button>
                    </div>
                </div>
            `;
        } else if (rankingState.loading) {
            return;
        }

        const seq = rankingState.seq;
        rankingState.loading = true;
        rankingState.errorType = '';
        rankingState.errorMsg = '';
        const loadMoreBtn = document.getElementById('v2RankingLoadMore');
        if (loadMoreBtn) {
            loadMoreBtn.textContent = '載入中...';
            loadMoreBtn.disabled = true;
        }

        const fetched = await fetchRankingItems(rankingState.tab, rankingState.mediaType || 'all', rankingState.start, rankingState.year || '', rankingState.region || '');
        if (seq !== rankingState.seq || currentRoute.page !== 'ranking') return;

        const isFailedFetch = !!(fetched && fetched.rankingSource !== 'vod_fallback' && (fetched.doubanStatus === 'error' || fetched.doubanStatus === 'disabled'));
        const beforeLen = rankingState.items.length;

        if (isFailedFetch) {
            rankingState.errorType = fetched.doubanStatus;
            rankingState.errorMsg = fetched.doubanErrorMsg || '排行榜資料讀取失敗，請稍後重試。';
        } else {
            const seen = new Set(rankingState.items.map(x => x.title.toLowerCase()));
            for (const it of fetched) {
                const k = (it.title || '').toLowerCase();
                if (!seen.has(k)) {
                    rankingState.items.push(it);
                    seen.add(k);
                }
            }
            rankingState.start += 20;
            rankingState.sourceLabel = fetched.rankingSource === 'vod_fallback' ? '影視站片單（備援）' : '豆瓣影視';
            rankingState.updatedAt = Date.now();
        }
        rankingState.loading = false;

        const grid = document.getElementById('v2RankingGrid');
        const countEl = document.getElementById('v2RankingCount');
        const metaEl = document.getElementById('v2RankingMeta');
        const noticeEl = document.getElementById('v2RankingNotice');

        if (metaEl) {
            if (rankingState.updatedAt) {
                const d = new Date(rankingState.updatedAt);
                const hh = String(d.getHours()).padStart(2, '0');
                const mm = String(d.getMinutes()).padStart(2, '0');
                metaEl.textContent = `資料來源：${rankingState.sourceLabel || '豆瓣影視'} · 更新時間：${hh}:${mm}`;
            } else if (rankingState.errorType === 'disabled') {
                metaEl.textContent = '資料來源：豆瓣推薦輔助已關閉';
            } else if (rankingState.errorType === 'error') {
                metaEl.textContent = '資料來源：讀取失敗';
            }
        }

        if (noticeEl) {
            if (rankingState.errorType === 'error' && rankingState.items.length > 0) {
                noticeEl.innerHTML = `讀取更多排行失敗：${esc(rankingState.errorMsg)} <button type="button" class="ml-2 underline text-amber-100 font-semibold" onclick="VantvApp.retryRankingLoad()">重試</button>`;
                noticeEl.classList.remove('hidden');
            } else if (fetched.rankingSource === 'vod_fallback' && rankingState.items.length > 0) {
                noticeEl.textContent = `註：目前改用影視站片單作為備援資料（${fetched.rankingFallbackReason || '豆瓣暫無回應'}）。`;
                noticeEl.classList.remove('hidden');
            } else if (!append) {
                noticeEl.classList.add('hidden');
            }
        }

        if (countEl) {
            if (rankingState.items.length === 0 && rankingState.errorType === 'disabled') {
                countEl.textContent = '豆瓣輔助未開啟';
            } else if (rankingState.items.length === 0 && rankingState.errorType === 'error') {
                countEl.textContent = '讀取失敗';
            } else {
                countEl.textContent = `Top ${rankingState.items.length}`;
            }
        }

        if (loadMoreBtn) {
            const added = rankingState.items.length - beforeLen;
            if (rankingState.items.length === 0 && (rankingState.errorType === 'disabled' || rankingState.errorType === 'error')) {
                loadMoreBtn.classList.add('hidden');
            } else {
                loadMoreBtn.classList.remove('hidden');
                if (rankingState.errorType === 'error') {
                    loadMoreBtn.textContent = '讀取失敗，點此重試';
                    loadMoreBtn.disabled = false;
                } else if (fetched.rankingSource === 'vod_fallback') {
                    loadMoreBtn.textContent = '已顯示備援榜單';
                    loadMoreBtn.disabled = true;
                } else if (append && added === 0) {
                    loadMoreBtn.textContent = '已顯示全部榜單';
                    loadMoreBtn.disabled = true;
                } else {
                    loadMoreBtn.textContent = fetched.length >= 10 ? '載入更多排行' : '已顯示全部榜單';
                    loadMoreBtn.disabled = fetched.length < 10;
                }
            }
        }

        if (grid) {
            if (rankingState.items.length > 0) {
                grid.innerHTML = renderRankingItemsLayout(rankingState.items);
            } else if (rankingState.errorType === 'disabled') {
                grid.innerHTML = `
                    <div class="v2-empty-state">
                        <p class="text-base font-medium text-slate-200 mb-1">豆瓣推薦輔助尚未開啟</p>
                        <p class="text-sm text-slate-400 mb-4">排行榜依賴豆瓣榜單資料，請先至設定頁開啟「豆瓣推薦資料輔助」。</p>
                        <button type="button" class="v2-btn-primary" onclick="VantvApp.navigate('settings')">前往設定開啟</button>
                    </div>
                `;
            } else if (rankingState.errorType === 'error') {
                grid.innerHTML = `
                    <div class="v2-empty-state">
                        <p class="text-base font-medium text-red-300 mb-1">排行榜讀取失敗</p>
                        <p class="text-sm text-slate-400 mb-4">${esc(rankingState.errorMsg || '無法取得豆瓣排行榜，請檢查網路或稍後重試。')}</p>
                        <button type="button" class="v2-btn-primary" onclick="VantvApp.retryRankingLoad()">重試</button>
                    </div>
                `;
            } else {
                grid.innerHTML = `<div class="v2-empty-state">目前條件下暫無排行榜資料，請嘗試調整年份或分類。</div>`;
            }
        }
    }

    function syncRankingUrl() {
        try {
            const qObj = { type: rankingState.mediaType, tab: rankingState.tab };
            if (rankingState.region) qObj.region = rankingState.region;
            if (rankingState.year) qObj.year = rankingState.year;
            const target = buildPath('ranking', '', qObj);
            window.history.replaceState({ page: 'ranking', param: '', queryObj: qObj }, '', isTauriWebView() ? `#${target}` : target);
        } catch (_) { /* ignore */ }
    }

    function setRankingType(mediaType) {
        rankingState.mediaType = mediaType || 'all';
        syncRankingUrl();
        loadRankingView(false);
    }

    function setRankingTab(tab) {
        rankingState.tab = normalizeRankingTab(tab);
        syncRankingUrl();
        loadRankingView(false);
    }

    function setRankingRegion(regionVal) {
        rankingState.region = normalizeRankingRegion(regionVal);
        syncRankingUrl();
        loadRankingView(false);
    }

    function setRankingYear(yearVal) {
        rankingState.year = yearVal || '';
        syncRankingUrl();
        loadRankingView(false);
    }

    function loadMoreRanking() {
        if (rankingState.loading) return;
        loadRankingView(true);
    }

    // =========================================================================
    // 7. MY LIST & HISTORY PAGE (/mylist)
    // =========================================================================
    function renderMyListView() {
        const root = document.getElementById('v2AppRoot');
        if (!root) return;

        const savedItems = window.VantvData.loadMyList();
        root.innerHTML = `
            <div class="v2-container py-6">
                <div class="v2-section-header">
                    <h1 class="v2-section-title" style="font-size:22px;">我的片單與紀錄</h1>
                    <button type="button" class="v2-tab" onclick="VantvApp.navigate('settings')">設定與資料備份</button>
                </div>

                <div class="v2-tabs mb-5">
                    <button type="button" class="v2-tab ${myListState.tab === 'mylist' ? 'active' : ''}" onclick="VantvApp.setMyListTab('mylist')">我的片單 (${savedItems.length})</button>
                    <button type="button" class="v2-tab ${myListState.tab === 'history' ? 'active' : ''}" onclick="VantvApp.setMyListTab('history')">觀看歷史</button>
                    <button type="button" class="v2-tab" onclick="VantvApp.navigate('downloads')">⬇ 下載專區</button>
                </div>

                <div id="v2MyListBody"></div>
            </div>
        `;

        const body = document.getElementById('v2MyListBody');
        if (!body) return;

        if (myListState.tab === 'mylist') {
            if (savedItems.length === 0) {
                body.innerHTML = `
                    <div class="v2-empty-state">
                        <p class="text-base font-medium text-slate-200 mb-2">你的片單目前是空的</p>
                        <p class="text-sm text-slate-400 mb-4">點擊任何電影或電視劇海報右上角的書籤按鈕，即可加入收藏。</p>
                        <button type="button" class="v2-btn-primary" onclick="VantvApp.navigate('home')">前往首頁探索</button>
                    </div>
                `;
            } else {
                body.innerHTML = `<div class="v2-poster-grid">${savedItems.map(i => renderMediaCard(i)).join('')}</div>`;
            }
        } else {
            // Preserve 100% of existing viewingHistory data and playback resume
            let history = [];
            try {
                history = JSON.parse(localStorage.getItem('viewingHistory') || '[]');
            } catch (e) { history = []; }

            if (!Array.isArray(history) || history.length === 0) {
                body.innerHTML = `<div class="v2-empty-state">尚無觀看歷史紀錄</div>`;
                return;
            }

            body.innerHTML = `
                <div class="flex justify-end mb-3">
                    <button type="button" class="v2-tab" onclick="if(typeof clearViewingHistory==='function'){clearViewingHistory(); setTimeout(()=>VantvApp.renderMyListView(), 300);}">清空觀看歷史</button>
                </div>
                <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    ${history.map(h => {
                        const safeUrl = String(h.url || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                        const safeTitle = String(h.title || '未知影片').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                        const epIdx = Number(h.episodeIndex || 0);
                        const pos = Number(h.playbackPosition || 0);
                        const timeText = h.timestamp ? new Date(h.timestamp).toLocaleString('zh-TW') : '';
                        return `
                            <div class="p-4 rounded-xl bg-[#0d1526] border border-slate-700/50 hover:border-sky-400/50 cursor-pointer flex items-center justify-between gap-3 transition"
                                 onclick="if(typeof playFromHistory==='function') playFromHistory('${safeUrl}', '${safeTitle}', ${epIdx}, ${pos})">
                                <div class="min-w-0 flex-1">
                                    <div class="font-semibold text-slate-100 truncate">${esc(h.title || '未知影片')}</div>
                                    <div class="text-xs text-slate-400 mt-1 flex flex-wrap gap-2">
                                        <span>第 ${epIdx + 1} 集</span>
                                        ${h.sourceName ? `<span>• ${esc(h.sourceName)}</span>` : ''}
                                        ${timeText ? `<span>• ${esc(timeText)}</span>` : ''}
                                    </div>
                                </div>
                                <button type="button" class="v2-icon-btn" title="刪除此紀錄"
                                        onclick="event.stopPropagation(); if(typeof deleteHistoryItem==='function'){deleteHistoryItem('${safeUrl}'); setTimeout(()=>VantvApp.renderMyListView(), 150);}">
                                    ✕
                                </button>
                            </div>
                        `;
                    }).join('')}
                </div>
            `;
        }
    }

    function setMyListTab(tab) {
        myListState.tab = tab;
        renderMyListView();
    }

    // =========================================================================
    // 7B. DOWNLOADS HUB PAGE (/downloads) — Background tasks + Offline library
    // =========================================================================
    let cachedOfflineVideos = [];
    let offlineSearchKeyword = '';

    function isDownloadsPage() {
        return currentRoute && currentRoute.page === 'downloads';
    }

    function renderDownloadsActiveTasks() {
        const container = document.getElementById('v2DlActiveSection');
        if (!container || !window.VanTVDownload) return;

        const tasks = window.VanTVDownload.getActiveTasks ? window.VanTVDownload.getActiveTasks() : [];
        const counts = window.VanTVDownload.getDownloadCounts ? window.VanTVDownload.getDownloadCounts() : { running: 0, finished: 0, total: 0 };

        if (tasks.length === 0) {
            container.innerHTML = '';
            return;
        }

        container.innerHTML = `
            <div class="mb-7 p-4 rounded-2xl bg-[#0d1526] border border-sky-500/25">
                <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div class="flex items-center gap-2">
                        <span class="text-sky-400 text-base">⬇</span>
                        <h2 class="text-base font-bold text-slate-100">進行中的背景下載</h2>
                        ${counts.running > 0
                            ? `<span class="px-2 py-0.5 text-xs font-semibold rounded-full bg-blue-600/30 text-sky-300 border border-sky-400/30">${counts.running} 項進行中</span>`
                            : `<span class="text-xs text-slate-400">(${counts.total} 項紀錄)</span>`
                        }
                    </div>
                    ${counts.finished > 0
                        ? `<button type="button" class="v2-tab" style="padding:4px 10px;font-size:12px;" onclick="if(window.VanTVDownload) window.VanTVDownload.clearFinishedTasks()">清空已完成紀錄</button>`
                        : ''
                    }
                </div>
                ${counts.running > 0
                    ? `<p class="text-xs text-sky-300/90 mb-3">離開此頁或繼續瀏覽其他分類時，下載會在背景自動進行並儲存到下方離線清單。</p>`
                    : ''
                }
                <div class="space-y-2.5">
                    ${tasks.map(item => {
                        const pct = Math.max(0, Math.min(100, Math.round(item.progress || 0)));
                        const isRunning = !['completed', 'failed', 'cancelled'].includes(item.status);
                        const barColor = item.status === 'completed'
                            ? '#22c55e'
                            : (item.status === 'failed' ? '#ef4444' : (item.status === 'cancelled' ? '#64748b' : '#38bdf8'));
                        const statusText = window.VanTVDownload.statusTextOf ? window.VanTVDownload.statusTextOf(item) : item.status;
                        const safeId = esc(item.task_id).replace(/'/g, "\\'");
                        return `
                            <div class="p-3 rounded-xl bg-[#13203b]/70 border border-slate-700/50">
                                <div class="flex items-center justify-between gap-3 mb-2">
                                    <div class="text-sm font-semibold text-slate-100 truncate flex-1">${esc(item.displayTitle || item.filename)}</div>
                                    ${isRunning
                                        ? `<button type="button" class="px-2.5 py-1 text-xs rounded-lg bg-red-900/45 text-red-300 border border-red-500/40 hover:bg-red-900/70" onclick="if(window.VanTVDownload) window.VanTVDownload.cancelVideoDownload('${safeId}')">停止</button>`
                                        : `<button type="button" class="px-2.5 py-1 text-xs rounded-lg bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700" onclick="if(window.VanTVDownload) window.VanTVDownload.removeFinishedTask('${safeId}')">移除</button>`
                                    }
                                </div>
                                <div class="h-1.5 bg-slate-700/80 rounded-full overflow-hidden mb-1.5">
                                    <div style="height:100%;width:${pct}%;background:${barColor};transition:width 0.25s ease;"></div>
                                </div>
                                <div class="flex items-center justify-between text-xs text-slate-400 gap-2">
                                    <span class="truncate">${esc(statusText)}</span>
                                    <span class="text-slate-200 font-medium flex-shrink-0">${pct}%</span>
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            </div>
        `;
    }

    function renderOfflineVideosGrid() {
        const listEl = document.getElementById('v2DlOfflineList');
        const summaryEl = document.getElementById('v2DlStorageSummary');
        if (!listEl) return;

        const fmtBytes = (b) => (window.VanTVDownload && window.VanTVDownload.formatBytes)
            ? window.VanTVDownload.formatBytes(b)
            : `${Math.round((b || 0) / 1048576)} MB`;

        const totalSize = cachedOfflineVideos.reduce((acc, it) => acc + (it.size || 0), 0);
        if (summaryEl) {
            summaryEl.textContent = cachedOfflineVideos.length > 0
                ? `已下載 ${cachedOfflineVideos.length} 部影片 · 共佔用 ${fmtBytes(totalSize)}`
                : '尚無已儲存的離線影片';
        }

        const kw = foldText(offlineSearchKeyword.trim());
        const filtered = kw
            ? cachedOfflineVideos.filter(it =>
                foldText(it.displayTitle).includes(kw) ||
                foldText(it.name).includes(kw)
            )
            : cachedOfflineVideos;

        if (filtered.length === 0) {
            listEl.innerHTML = kw
                ? `<div class="v2-empty-state">找不到符合「${esc(offlineSearchKeyword)}」的離線影片</div>`
                : `
                    <div class="v2-empty-state">
                        <p class="text-base font-medium text-slate-200 mb-2">目前還沒有已下載的離線影片</p>
                        <p class="text-sm text-slate-400 mb-4">點進任何電影或電視劇詳情頁點「下載劇集」，或在播放頁點「下載影片」，完成後都會自動出現在這裡。</p>
                        <button type="button" class="v2-btn-primary" onclick="VantvApp.navigate('home')">瀏覽熱門影視</button>
                    </div>
                `;
            return;
        }

        listEl.innerHTML = `
            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                ${filtered.map((item, idx) => {
                    const sizeStr = fmtBytes(item.size);
                    const dateStr = item.modifiedMs
                        ? new Date(item.modifiedMs).toLocaleString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
                        : '';
                    const origIdx = cachedOfflineVideos.indexOf(item);
                    return `
                        <div class="p-3.5 rounded-xl bg-[#0d1526] border border-slate-700/50 hover:border-sky-400/50 transition flex flex-col justify-between gap-3">
                            <div class="flex items-start gap-3 min-w-0">
                                <div class="w-14 h-20 rounded-lg bg-[#13203b] border border-slate-700/60 overflow-hidden flex items-center justify-center flex-shrink-0 relative">
                                    ${item.poster
                                        ? `<img src="${esc(item.poster)}" data-original-src="${esc(item.poster)}" alt="${esc(item.displayTitle)}" class="w-full h-full object-cover" loading="lazy" referrerpolicy="no-referrer-when-downgrade" onerror="if(window.VanTVDownload){window.VanTVDownload.loadImageFallback(this, this.dataset.originalSrc);}else{this.onerror=null;this.src='image/nomedia.png';}">`
                                        : `<svg class="w-7 h-7 text-sky-400/80" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>`
                                    }
                                    <span class="absolute bottom-1 right-1 px-1 py-0.5 text-[10px] font-bold rounded bg-slate-950/85 text-sky-300">${esc(item.ext || 'VIDEO')}</span>
                                </div>
                                <div class="min-w-0 flex-1">
                                    <div class="font-semibold text-sm text-slate-100 line-clamp-2 leading-snug" title="${esc(item.displayTitle)}">${esc(item.displayTitle)}</div>
                                    <div class="text-xs text-slate-400 mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5">
                                        <span>${esc(sizeStr)}</span>
                                        ${dateStr ? `<span>• ${esc(dateStr)}</span>` : ''}
                                    </div>
                                    <div class="text-[11px] text-slate-500 mt-1 truncate" title="${esc(item.path)}">${esc(item.name)}</div>
                                </div>
                            </div>
                            <div class="flex items-center gap-2 pt-2 border-t border-slate-800/80">
                                <button type="button" class="v2-btn-primary flex-1 justify-center" style="padding:7px 12px;font-size:12px;" onclick="VantvApp.playOfflineVideo(${origIdx})">
                                    ▶ 立即播放
                                </button>
                                <button type="button" title="改用系統外部播放器開啟" class="px-2.5 py-1.5 rounded-lg bg-[#13203b] hover:bg-slate-700 border border-slate-700/70 text-slate-300 text-xs font-medium transition" onclick="VantvApp.openOfflineVideoExternal(${origIdx})">
                                    外開
                                </button>
                                <button type="button" class="px-2.5 py-1.5 rounded-lg bg-red-950/50 hover:bg-red-900/60 border border-red-800/50 text-red-300 text-xs font-medium transition" onclick="VantvApp.removeOfflineVideo(${origIdx})">
                                    刪除
                                </button>
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    }

    async function refreshDownloadedVideos() {
        const listEl = document.getElementById('v2DlOfflineList');
        const pathEl = document.getElementById('v2DlStoragePath');
        if (!window.VanTVDownload || typeof window.VanTVDownload.listDownloadedVideos !== 'function') {
            if (listEl) listEl.innerHTML = `<div class="v2-empty-state">下載模組尚未就緒</div>`;
            return;
        }
        if (listEl) {
            listEl.innerHTML = `<div class="v2-empty-state">正在掃描本機已下載影片...</div>`;
        }
        if (typeof window.VanTVDownload.hydrateDownloadsFromRust === 'function') {
            window.VanTVDownload.hydrateDownloadsFromRust(true);
        }
        const res = await window.VanTVDownload.listDownloadedVideos();
        if (pathEl && res.storageLabel) {
            pathEl.textContent = `儲存位置：${res.storageLabel}`;
        }
        if (res.unsupported) {
            cachedOfflineVideos = [];
            if (listEl) {
                listEl.innerHTML = `<div class="v2-empty-state">瀏覽器模式無法直接讀取本機影片資料夾，請使用 Android 或桌面版 VANTV App。</div>`;
            }
            return;
        }
        if (!res.ok) {
            cachedOfflineVideos = [];
            if (listEl) {
                listEl.innerHTML = `<div class="v2-empty-state">讀取離線影片失敗：${esc(res.error || '未知錯誤')}</div>`;
            }
            return;
        }
        cachedOfflineVideos = Array.isArray(res.items) ? res.items : [];
        renderOfflineVideosGrid();
    }

    let activeOfflineItem = null;
    let offlinePosTimer = null;
    let offlineFsListener = null;
    const OFFLINE_SPEEDS = [1, 1.25, 1.5, 2, 0.75];

    function saveOfflinePlaybackPosition() {
        const video = document.getElementById('v2OfflineVideo');
        if (!video || !activeOfflineItem) return;
        const pos = Number(video.currentTime || 0);
        const dur = Number(video.duration || 0);
        if (dur > 10 && pos > 5) {
            try {
                const key = `vantv_offline_pos_${activeOfflineItem.name || activeOfflineItem.id}`;
                if (pos > dur - 15) localStorage.removeItem(key);
                else localStorage.setItem(key, String(Math.floor(pos)));
            } catch (_) { /* ignore */ }
        }
    }

    function closeOfflinePlayer() {
        saveOfflinePlaybackPosition();
        if (offlinePosTimer) {
            clearInterval(offlinePosTimer);
            offlinePosTimer = null;
        }
        if (offlineFsListener) {
            document.removeEventListener('fullscreenchange', offlineFsListener);
            offlineFsListener = null;
        }
        if (document.fullscreenElement && document.exitFullscreen) {
            document.exitFullscreen().catch(() => {});
        }
        if (window.VanTVDownload && typeof window.VanTVDownload.setScreenOrientation === 'function') {
            window.VanTVDownload.setScreenOrientation('auto');
        }
        const overlay = document.getElementById('v2OfflinePlayerOverlay');
        if (overlay) {
            const v = overlay.querySelector('video');
            if (v) {
                try { v.pause(); v.removeAttribute('src'); v.load(); } catch (_) {}
            }
            overlay.remove();
        }
        activeOfflineItem = null;
    }

    function seekOfflineVideo(deltaSec) {
        const video = document.getElementById('v2OfflineVideo');
        if (!video) return;
        const dur = Number(video.duration || 0);
        let next = Number(video.currentTime || 0) + deltaSec;
        if (next < 0) next = 0;
        if (dur > 1 && next > dur - 0.5) next = Math.max(0, dur - 0.5);
        video.currentTime = next;
        if (typeof showToast === 'function') {
            showToast(deltaSec > 0 ? `快進 ${deltaSec} 秒` : `倒退 ${Math.abs(deltaSec)} 秒`, 'info');
        }
    }

    function skipOfflineIntro() {
        const video = document.getElementById('v2OfflineVideo');
        if (!video) return;
        const introSec = parseInt(localStorage.getItem('vantvSkipIntroSec') || '90', 10) || 90;
        const cur = Number(video.currentTime || 0);
        const dur = Number(video.duration || 0);
        let target = cur < introSec - 2 ? introSec : cur + introSec;
        if (dur > 1 && target > dur - 1) target = Math.max(0, dur - 1);
        video.currentTime = target;
        if (typeof showToast === 'function') showToast(`已跳過片頭（${introSec} 秒）`, 'info');
    }

    function cycleOfflineSpeed() {
        const video = document.getElementById('v2OfflineVideo');
        const btn = document.getElementById('v2OfflineSpeedBtn');
        if (!video) return;
        const cur = Number(video.playbackRate || 1);
        const idx = OFFLINE_SPEEDS.indexOf(cur);
        const next = OFFLINE_SPEEDS[(idx + 1) % OFFLINE_SPEEDS.length];
        video.playbackRate = next;
        try { localStorage.setItem('vantvPlaybackSpeed', String(next)); } catch (_) {}
        if (btn) btn.textContent = `${next}x`;
        if (typeof showToast === 'function') showToast(`播放速度：${next}x`, 'info');
    }

    function toggleOfflineFullscreen() {
        const stage = document.getElementById('v2OfflineVideoStage') || document.getElementById('v2OfflineVideo');
        if (!stage) return;
        if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
        } else if (stage.requestFullscreen) {
            stage.requestFullscreen().catch(() => {});
            if (window.VanTVDownload) window.VanTVDownload.setScreenOrientation('landscape');
        }
    }

    function openInAppOfflinePlayer(item, streamUrl, mimeType, origIdx) {
        closeOfflinePlayer();
        activeOfflineItem = item;

        const savedSpeed = parseFloat(localStorage.getItem('vantvPlaybackSpeed') || '1') || 1;
        const introSec = parseInt(localStorage.getItem('vantvSkipIntroSec') || '90', 10) || 90;

        const overlay = document.createElement('div');
        overlay.id = 'v2OfflinePlayerOverlay';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;background:#050912;display:flex;flex-direction:column;color:#f1f5f9;';
        overlay.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;background:#0b1324;border-bottom:1px solid rgba(148,163,184,0.18);">
                <button type="button" onclick="VantvApp.closeOfflinePlayer()" class="px-3 py-1.5 rounded-lg bg-[#13203b] hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-semibold flex-shrink-0">
                    ← 返回下載專區
                </button>
                <div class="min-w-0 flex-1 text-center">
                    <div class="text-sm font-bold text-slate-100 truncate">${esc(item.displayTitle || item.name)}</div>
                    <div class="text-[11px] text-sky-400">離線播放 · 無需網路</div>
                </div>
                <button type="button" onclick="VantvApp.openOfflineVideoExternal(${origIdx})" class="px-2.5 py-1.5 rounded-lg bg-[#13203b] hover:bg-slate-700 border border-slate-700 text-slate-300 text-xs flex-shrink-0">
                    外開
                </button>
            </div>
            <div id="v2OfflineVideoStage" style="flex:1;min-height:0;background:#000;display:flex;align-items:center;justify-content:center;position:relative;">
                <video id="v2OfflineVideo" controls autoplay playsinline preload="metadata" style="width:100%;height:100%;max-height:100%;object-fit:contain;background:#000;">
                    <source src="${esc(streamUrl)}" type="${esc(mimeType || 'video/mp4')}">
                </video>
            </div>
            <div style="padding:10px 14px;background:#0b1324;border-top:1px solid rgba(148,163,184,0.18);display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
                <div class="flex flex-wrap items-center gap-1.5">
                    <button type="button" onclick="VantvApp.seekOfflineVideo(-10)" class="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-[#13203b] border border-slate-700 text-slate-100 active:scale-95">⏪ -10s</button>
                    <button type="button" onclick="VantvApp.seekOfflineVideo(10)" class="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-[#13203b] border border-slate-700 text-slate-100 active:scale-95">+10s ⏩</button>
                    <button type="button" onclick="VantvApp.seekOfflineVideo(30)" class="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-[#13203b] border border-slate-700 text-sky-300 active:scale-95">+30s ⏩</button>
                    <button type="button" onclick="VantvApp.skipOfflineIntro()" class="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-blue-600/90 border border-blue-400/50 text-white active:scale-95">⏭ 跳過片頭 (${introSec}s)</button>
                </div>
                <div class="flex items-center gap-2 ml-auto">
                    <button type="button" id="v2OfflineSpeedBtn" onclick="VantvApp.cycleOfflineSpeed()" class="px-2.5 py-1.5 text-xs font-bold rounded-lg bg-[#13203b] border border-slate-700 text-sky-300">${savedSpeed}x</button>
                    <button type="button" onclick="VantvApp.toggleOfflineFullscreen()" class="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-[#13203b] border border-slate-700 text-slate-100">⛶ 全螢幕</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        const video = document.getElementById('v2OfflineVideo');
        if (!video) return;

        video.addEventListener('loadedmetadata', () => {
            video.playbackRate = savedSpeed;
            try {
                const posKey = `vantv_offline_pos_${item.name || item.id}`;
                const savedPos = parseInt(localStorage.getItem(posKey) || '0', 10);
                if (savedPos > 10 && video.duration > 0 && savedPos < video.duration - 10) {
                    video.currentTime = savedPos;
                    if (typeof showToast === 'function') showToast(`已從 ${formatWatchTime(savedPos)} 繼續播放`, 'info');
                }
            } catch (_) { /* ignore */ }
        });

        video.addEventListener('error', () => {
            if (typeof showToast === 'function') {
                showToast('內建解碼此檔案失敗，您可點右上角「外開」使用系統播放器', 'error');
            }
        });

        // Double-tap left/right seek inside offline player
        let lastTapTime = 0;
        let lastTapSide = '';
        video.addEventListener('touchend', (ev) => {
            if (!ev.changedTouches || ev.changedTouches.length !== 1) return;
            const now = Date.now();
            const touch = ev.changedTouches[0];
            const rect = video.getBoundingClientRect();
            const relX = rect.width > 0 ? (touch.clientX - rect.left) / rect.width : 0.5;
            const side = relX < 0.32 ? 'left' : (relX > 0.68 ? 'right' : 'center');
            if (side !== 'center' && side === lastTapSide && (now - lastTapTime) < 320) {
                lastTapTime = 0;
                lastTapSide = '';
                seekOfflineVideo(side === 'right' ? 10 : -10);
            } else {
                lastTapTime = now;
                lastTapSide = side;
            }
        }, { passive: true });

        const onFsChange = () => {
            if (!window.VanTVDownload) return;
            if (document.fullscreenElement) {
                window.VanTVDownload.setScreenOrientation('landscape');
            } else {
                window.VanTVDownload.setScreenOrientation('auto');
            }
        };
        offlineFsListener = onFsChange;
        document.addEventListener('fullscreenchange', offlineFsListener);

        offlineKeyListener = (ev) => {
            if (!document.getElementById('v2OfflinePlayerOverlay')) return;
            const tag = ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : '';
            if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
            if (ev.key === 'Escape' && !document.fullscreenElement) {
                ev.preventDefault();
                closeOfflinePlayer();
            } else if (ev.key === ' ' || ev.code === 'Space') {
                ev.preventDefault();
                if (video.paused) video.play().catch(() => {});
                else video.pause();
            } else if (ev.key === 'ArrowLeft') {
                ev.preventDefault();
                seekOfflineVideo(-10);
            } else if (ev.key === 'ArrowRight') {
                ev.preventDefault();
                seekOfflineVideo(10);
            } else if (ev.key === 'f' || ev.key === 'F') {
                ev.preventDefault();
                toggleOfflineFullscreen();
            }
        };
        document.addEventListener('keydown', offlineKeyListener);

        video.addEventListener('pause', saveOfflinePlaybackPosition);
        offlinePosTimer = setInterval(saveOfflinePlaybackPosition, 3000);
    }

    async function playOfflineVideo(index) {
        const item = cachedOfflineVideos[index];
        if (!item || !window.VanTVDownload) return;

        if (typeof window.VanTVDownload.getPlayableOfflineUrl === 'function') {
            const isLegacyTs = (item.ext || '').toUpperCase() === 'TS';
            const isAndroid = typeof window.VanTVDownload.isAndroidNative === 'function' && window.VanTVDownload.isAndroidNative();
            if (isAndroid && isLegacyTs && typeof showLoading === 'function') {
                showLoading('正在將舊版 TS 影片無損轉為內建播放格式...');
            }
            try {
                const res = await window.VanTVDownload.getPlayableOfflineUrl(
                    item.uri || item.path,
                    item.mimeType || 'video/mp4',
                    item.name || ''
                );
                if (typeof hideLoading === 'function') hideLoading();
                if (res && res.ok && res.url) {
                    openInAppOfflinePlayer(item, res.url, res.mimeType || 'video/mp4', index);
                    return;
                }
                if (res && !res.fallbackExternal && res.error && typeof showToast === 'function') {
                    showToast(res.error, 'warning');
                }
            } catch (e) {
                if (typeof hideLoading === 'function') hideLoading();
                console.warn('[VantvApp] In-app offline playback prepare failed:', e);
            }
        }

        // Fallback to system external player on Desktop or exotic codecs
        await window.VanTVDownload.openDownloadedVideo(item.uri || item.path, item.mimeType || 'video/*');
    }

    async function openOfflineVideoExternal(index) {
        const item = cachedOfflineVideos[index];
        if (!item || !window.VanTVDownload) return;
        await window.VanTVDownload.openDownloadedVideo(item.uri || item.path, item.mimeType || 'video/*');
    }

    async function removeOfflineVideo(index) {
        const item = cachedOfflineVideos[index];
        if (!item || !window.VanTVDownload) return;
        const ok = window.confirm(`確定要刪除「${item.displayTitle || item.name}」嗎？刪除後將從裝置儲存空間移除。`);
        if (!ok) return;
        const deleted = await window.VanTVDownload.deleteDownloadedVideo(item.uri || item.path, item.name);
        if (deleted) {
            cachedOfflineVideos.splice(index, 1);
            renderOfflineVideosGrid();
        }
    }

    function filterOfflineVideos(val) {
        offlineSearchKeyword = val || '';
        renderOfflineVideosGrid();
    }

    function renderDownloadsView() {
        const root = document.getElementById('v2AppRoot');
        if (!root) return;

        if (window.VanTVDownload && typeof window.VanTVDownload.hideDownloadManager === 'function') {
            window.VanTVDownload.hideDownloadManager(false);
        }

        const isDesktopTauri = !!(window.VanTVDownload &&
            typeof window.VanTVDownload.getTauriInvoke === 'function' &&
            window.VanTVDownload.getTauriInvoke() &&
            (!window.VanTVDownload.isAndroidNative || !window.VanTVDownload.isAndroidNative()));

        const savedCount = window.VantvData.loadMyList().length;
        root.innerHTML = `
            <div class="v2-container py-6">
                <div class="v2-section-header flex-wrap gap-3">
                    <div>
                        <h1 class="v2-section-title" style="font-size:22px;">下載專區</h1>
                        <p id="v2DlStoragePath" class="text-xs text-slate-400 mt-1">儲存位置：${isDesktopTauri ? '本機 下載 / vantv 資料夾' : '手機儲存空間 / Download / vantv'}</p>
                    </div>
                    <div class="flex items-center gap-2">
                        ${isDesktopTauri ? `<button type="button" class="v2-tab" onclick="if(window.VanTVDownload) window.VanTVDownload.openDownloadsFolder()">📂 開啟資料夾</button>` : ''}
                        <button type="button" class="v2-tab" onclick="VantvApp.refreshDownloadedVideos()">⟳ 重新整理</button>
                    </div>
                </div>

                <div class="v2-tabs mb-5">
                    <button type="button" class="v2-tab" onclick="VantvApp.navigate('mylist')">我的片單 (${savedCount})</button>
                    <button type="button" class="v2-tab" onclick="VantvApp.navigate('mylist', 'history')">觀看歷史</button>
                    <button type="button" class="v2-tab active" onclick="VantvApp.refreshDownloadedVideos()">⬇ 下載專區</button>
                </div>

                <!-- 進行中的背景下載 -->
                <div id="v2DlActiveSection"></div>

                <!-- 已下載離線影片 -->
                <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div>
                        <h2 class="text-base font-bold text-slate-100">已下載的離線影片</h2>
                        <p id="v2DlStorageSummary" class="text-xs text-slate-400 mt-0.5">正在讀取...</p>
                    </div>
                    <input type="search" value="${esc(offlineSearchKeyword)}" placeholder="篩選已下載影片..."
                           oninput="VantvApp.filterOfflineVideos(this.value)"
                           class="px-3 py-1.5 text-xs rounded-lg bg-[#0d1526] border border-slate-700/60 text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-400 w-48 max-w-full">
                </div>

                <div id="v2DlOfflineList"></div>
            </div>
        `;

        renderDownloadsActiveTasks();
        refreshDownloadedVideos();
    }

    // =========================================================================
    // 8. SEARCH PAGE (/search) — Full-field search, URL query sync, instant search
    // =========================================================================
    function renderSearchShell() {
        const root = document.getElementById('v2AppRoot');
        if (!root) return;

        root.innerHTML = `
            <div class="v2-container py-6">
                <div class="v2-section-header">
                    <h1 class="v2-section-title" style="font-size:22px;">精準找片</h1>
                    <span id="v2SearchCount" class="text-xs text-slate-400"></span>
                </div>

                <!-- Search Bar -->
                <div class="flex gap-2 mb-4">
                    <input id="v2SearchInput"
                           type="text"
                           class="v2-input flex-1"
                           style="height:46px;font-size:15px;"
                           placeholder="搜尋中文片名、原文片名、別名、演員、導演、國家、類型或年份..."
                           value="${esc(searchState.q)}"
                           oninput="if(!event.isComposing){VantvApp.onSearchInput(this.value);}"
                           oncompositionstart="VantvApp.cancelSearchDebounce()"
                           oncompositionend="VantvApp.onSearchInput(this.value)"
                           onkeydown="if(event.key==='Enter'&&!event.isComposing&&event.keyCode!==229){VantvApp.executeSearch();}">
                    <button type="button" class="v2-btn-primary" onclick="VantvApp.executeSearch()">搜尋</button>
                </div>

                <!-- Multi-dimensional Filter Panel -->
                <div class="v2-filter-panel">
                    <div class="v2-filter-row">
                        <span class="v2-filter-label">影片類型</span>
                        <div class="v2-tabs">
                            <button type="button" class="v2-tab ${searchState.type === '' ? 'active' : ''}" onclick="VantvApp.updateSearchFilter('type', '')">全部</button>
                            <button type="button" class="v2-tab ${searchState.type === 'movie' ? 'active' : ''}" onclick="VantvApp.updateSearchFilter('type', 'movie')">電影</button>
                            <button type="button" class="v2-tab ${searchState.type === 'series' ? 'active' : ''}" onclick="VantvApp.updateSearchFilter('type', 'series')">電視劇</button>
                            <button type="button" class="v2-tab ${searchState.type === 'variety' ? 'active' : ''}" onclick="VantvApp.updateSearchFilter('type', 'variety')">綜藝</button>
                            <button type="button" class="v2-tab ${searchState.type === 'anime' ? 'active' : ''}" onclick="VantvApp.updateSearchFilter('type', 'anime')">動漫</button>
                            <button type="button" class="v2-tab ${searchState.type === 'documentary' ? 'active' : ''}" onclick="VantvApp.updateSearchFilter('type', 'documentary')">紀錄片</button>
                        </div>
                    </div>

                    <div class="v2-filter-row">
                        <span class="v2-filter-label">國家地區</span>
                        <select class="v2-select" onchange="VantvApp.updateSearchFilter('country', this.value)">
                            <option value="">全部國家</option>
                            ${window.VantvData.COUNTRIES.map(c => `<option value="${c.slug}" ${searchState.country === c.slug ? 'selected' : ''}>${c.flag} ${esc(c.name)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">年份</span>
                        <select class="v2-select" onchange="VantvApp.updateSearchFilter('year', this.value)">
                            ${window.VantvData.YEAR_OPTIONS.map(y => `<option value="${y.value}" ${searchState.year === y.value ? 'selected' : ''}>${esc(y.label)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">題材</span>
                        <select class="v2-select" onchange="VantvApp.updateSearchFilter('genre', this.value)">
                            <option value="">全部題材</option>
                            ${window.VantvData.GENRE_LIST.map(g => `<option value="${esc(g.label)}" ${searchState.genre === g.label ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}
                        </select>

                        <span class="v2-filter-label">最低評分</span>
                        <select class="v2-select" onchange="VantvApp.updateSearchFilter('minRating', this.value)">
                            <option value="">不限評分</option>
                            <option value="8" ${searchState.minRating === '8' ? 'selected' : ''}>8.0 分以上</option>
                            <option value="7" ${searchState.minRating === '7' ? 'selected' : ''}>7.0 分以上</option>
                            <option value="6" ${searchState.minRating === '6' ? 'selected' : ''}>6.0 分以上</option>
                        </select>

                        <span class="v2-filter-label">排序</span>
                        <select class="v2-select" onchange="VantvApp.updateSearchFilter('sort', this.value)">
                            <option value="published_at" ${searchState.sort === 'published_at' ? 'selected' : ''}>最新上架</option>
                            <option value="release_date" ${searchState.sort === 'release_date' ? 'selected' : ''}>最新上映</option>
                            <option value="latest_episode_at" ${searchState.sort === 'latest_episode_at' ? 'selected' : ''}>最新更新</option>
                            <option value="rating" ${searchState.sort === 'rating' ? 'selected' : ''}>評分最高</option>
                            <option value="view_count" ${searchState.sort === 'view_count' ? 'selected' : ''}>觀看次數最多</option>
                        </select>

                        <label class="v2-filter-label"><input type="checkbox" ${searchState.showExtras ? 'checked' : ''} onchange="VantvApp.updateSearchFilter('showExtras', this.checked)"> 顯示解說與預告</label>

                        <button type="button" class="v2-tab" onclick="VantvApp.clearSearchFilters()">清除篩選</button>
                    </div>
                </div>

                <div id="v2SearchResults" class="v2-poster-grid"></div>
                <div class="mt-6 text-center">
                    <button id="v2SearchLoadMore" type="button" class="v2-btn-secondary hidden" onclick="VantvApp.loadMoreSearch()">載入更多搜尋結果</button>
                </div>
            </div>
        `;
    }

    function syncSearchUrl() {
        const qObj = {};
        if (searchState.q) qObj.q = searchState.q;
        if (searchState.type) qObj.type = searchState.type;
        if (searchState.country) qObj.country = searchState.country;
        if (searchState.year) qObj.year = searchState.year;
        if (searchState.genre) qObj.genre = searchState.genre;
        if (searchState.minRating) qObj.minRating = searchState.minRating;
        if (searchState.sort && searchState.sort !== 'published_at') qObj.sort = searchState.sort;

        const url = buildPath('search', '', qObj);
        try {
            if (isTauriWebView()) window.history.replaceState({}, '', `#${url}`);
            else window.history.replaceState({}, '', url);
        } catch (_) { /* ignore */ }
    }

    function cancelSearchDebounce() {
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = null;
    }

    function onSearchInput(val) {
        searchState.q = val;
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
            executeSearch(false);
        }, 420);
    }

    function scoreSearchRelevance(item, q) {
        // 原關鍵字與譯名取最高分
        return Math.max(0, ...window.VantvData.expandQuery(q).map(term => scoreOneTerm(item, term)));
    }

    function scoreOneTerm(item, q) {
        const toSimp = (window.VantvData && window.VantvData.toSimplified) ? window.VantvData.toSimplified : (s => String(s || ''));
        const qSimp = toSimp(String(q || '').trim()).toLowerCase();
        if (!qSimp) return 1;
        const titleSimp = toSimp(item.title || '').toLowerCase();
        const qCompact = qSimp.replace(/\s+/g, '');
        const titleCompact = titleSimp.replace(/\s+/g, '');

        if (titleSimp === qSimp || titleCompact === qCompact) return 4;
        if (titleSimp.startsWith(qSimp) || titleCompact.startsWith(qCompact)) return 3;
        if (titleSimp.includes(qSimp) || titleCompact.includes(qCompact)) return 2;
        if (window.VantvData.matchesQueryAcrossFields(item, q)) return 1;
        return 0;
    }

    async function executeSearch(append = false) {
        cancelSearchDebounce();
        const inputEl = document.getElementById('v2SearchInput');
        if (inputEl) searchState.q = inputEl.value.trim();

        syncSearchUrl();
        const grid = document.getElementById('v2SearchResults');
        const countEl = document.getElementById('v2SearchCount');
        const loadMoreBtn = document.getElementById('v2SearchLoadMore');
        if (!grid) return;

        if (!append) {
            searchState.seq = (searchState.seq || 0) + 1;
            searchState.exhausted = new Set();
            searchState.page = 1;
            searchState.start = 0;
            searchState.rawItems = [];
            grid.innerHTML = renderSkeletonCards(12);
            if (countEl) countEl.textContent = '搜尋中...';
            if (loadMoreBtn) loadMoreBtn.classList.add('hidden');
        } else if (loadMoreBtn) {
            loadMoreBtn.textContent = '載入中...';
            loadMoreBtn.disabled = true;
        }

        searchState.loading = true;
        searchState.error = '';
        const seq = searchState.seq;
        const exhausted = searchState.exhausted;

        try {
            const q = searchState.q.trim();
            if (!append && q && typeof saveSearchHistory === 'function') {
                saveSearchHistory(q);
            }

            let vodResults = [];
            let doubanResults = [];

            if (q) {
                // 哪一站先回應就先顯示
                const onPartial = append ? null : (items, done, total) => {
                    if (seq !== searchState.seq) return;
                    mergeSearchItems(items);
                    renderSearchResults(false, { done, total });
                };
                const terms = window.VantvData.expandQuery(q);
                const jobs = [window.VantvData.searchAllVodSources(q, searchState.page, exhausted, onPartial)];
                if (!append) {
                    jobs.push(window.VantvData.fetchVodMultiPage({ mediaType: 'all', pages: [1, 2], maxSources: 2 }));
                }
                const [directMatches, recentCatalog = []] = await Promise.all(jobs);
                if (seq !== searchState.seq) return; // 已有更新的搜尋
                const catalogFieldMatches = recentCatalog.filter(it => terms.some(t => window.VantvData.matchesQueryAcrossFields(it, t)));
                vodResults = [...directMatches, ...catalogFieldMatches];
                searchState.page += 1;
            } else {
                const effectiveYear = searchState.year;
                const yCfg = window.VantvData.YEAR_OPTIONS.find(y => y.value === effectiveYear);
                const cCfg = window.VantvData.COUNTRIES.find(c => c.slug === searchState.country);
                const gCfg = window.VantvData.GENRE_LIST.find(g => g.label === searchState.genre);
                const dTagMap = { '': '', movie: '电影', series: '电视剧', variety: '综艺', anime: '动画', documentary: '纪录片' };
                const dSort = searchState.sort === 'rating' ? 'S' : (searchState.sort === 'view_count' ? 'T' : 'R');

                const pagesToFetch = append ? [searchState.page] : [1, 2];
                const [recentVod, dFeed] = await Promise.all([
                    window.VantvData.fetchVodMultiPage({ mediaType: searchState.type || 'all', pages: pagesToFetch, maxSources: 2 }),
                    (effectiveYear || searchState.country || searchState.genre || searchState.minRating || searchState.sort === 'rating')
                        ? window.VantvData.fetchDoubanFeed({
                            tags: dTagMap[searchState.type] || '',
                            countries: cCfg ? cCfg.doubanCountry : '',
                            year_range: yCfg && yCfg.range ? yCfg.range : '',
                            genres: gCfg ? gCfg.match[0] : '',
                            sort: dSort,
                            start: searchState.start,
                            mediaTypeHint: searchState.type || 'all',
                            countryHint: cCfg ? cCfg.name : '',
                            genreHint: searchState.genre
                        })
                        : Promise.resolve([])
                ]);
                if (seq !== searchState.seq) return;
                vodResults = recentVod;
                doubanResults = dFeed;
                searchState.page = append ? searchState.page + 1 : 3;
                searchState.start += 20;
            }

            const beforeCount = searchState.rawItems.length;
            const dedup = new Map();
            for (const it of [...searchState.rawItems, ...vodResults, ...doubanResults]) {
                const key = `${it.provider}:${it.id}`;
                if (!dedup.has(key)) dedup.set(key, it);
            }
            searchState.rawItems = Array.from(dedup.values());
            const reachedEnd = q
                ? window.VantvData.isKeywordSearchDone(q, exhausted)
                : append && searchState.rawItems.length === beforeCount;
            renderSearchResults(reachedEnd);
        } catch (err) {
            if (seq !== searchState.seq) return;
            console.error('[VantvSearch] Error:', err);
            searchState.error = '搜尋過程發生錯誤，請檢查網路或稍後重試。';
            if (!append) {
                grid.innerHTML = `<div class="v2-empty-state col-span-full text-red-400">${esc(searchState.error)}</div>`;
                if (countEl) countEl.textContent = '搜尋失敗';
            }
        } finally {
            if (seq === searchState.seq) searchState.loading = false;
        }
    }

    // 比對前統一轉簡體小寫
    function foldText(s) {
        return window.VantvData.toSimplified(String(s || '')).toLowerCase();
    }

    function mergeSearchItems(items) {
        const dedup = new Map();
        for (const it of [...searchState.rawItems, ...items]) {
            const key = `${it.provider}:${it.id}`;
            if (!dedup.has(key)) dedup.set(key, it);
        }
        searchState.rawItems = Array.from(dedup.values());
    }

    function loadMoreSearch() {
        if (searchState.loading) return;
        executeSearch(true);
    }

    function renderSearchResults(reachedEnd = false, progress = null) {
        const grid = document.getElementById('v2SearchResults');
        const countEl = document.getElementById('v2SearchCount');
        const loadMoreBtn = document.getElementById('v2SearchLoadMore');
        if (!grid) return;

        const q = searchState.q.trim();
        const effectiveYear = searchState.year;

        let list = searchState.rawItems.filter(item => {
            if (!searchState.showExtras && window.VantvData.isExtraItem(item)) return false;
            if (searchState.type && item.media_type !== searchState.type) return false;
            if (searchState.country && !window.VantvData.matchesCountry(item, searchState.country)) return false;
            if (effectiveYear && !window.VantvData.matchesYear(item, effectiveYear)) return false;
            if (searchState.genre && !window.VantvData.matchesGenre(item, searchState.genre)) return false;
            if (searchState.minRating && (!item.rating || item.rating < parseFloat(searchState.minRating))) return false;
            return true;
        });

        if (q) {
            const scored = list.map(it => ({ item: it, score: scoreSearchRelevance(it, q) }));
            const relevant = scored.filter(s => s.score > 0);
            const activeSet = relevant;
            const sortedByUser = window.VantvData.sortMediaItems(activeSet.map(s => s.item), searchState.sort);
            const scoreMap = new Map(activeSet.map(s => [s.item, s.score]));
            sortedByUser.sort((a, b) => (scoreMap.get(b) || 0) - (scoreMap.get(a) || 0));
            // 搶先版保留，但排到最後
            const isEarly = it => /抢先|搶先/.test(`${it.title} ${it.latest_episode_label}`) ? 1 : 0;
            sortedByUser.sort((a, b) => isEarly(a) - isEarly(b));
            list = sortedByUser;
        } else {
            list = window.VantvData.sortMediaItems(list, searchState.sort);
        }

        const groups = window.VantvSearchExtras.groupItems(list);
        const status = progress && progress.done < progress.total ? `（已回應 ${progress.done}/${progress.total} 站）` : '';
        if (progress && groups.length === 0) { // 還在等其他站，先保留載入畫面
            if (countEl) countEl.textContent = `搜尋中...${status}`;
            return;
        }
        if (countEl) countEl.textContent = `找到 ${groups.length} 部${status}`;
        if (loadMoreBtn && !progress) {
            if (list.length === 0 && reachedEnd) {
                loadMoreBtn.classList.add('hidden');
            } else {
                loadMoreBtn.classList.remove('hidden');
                loadMoreBtn.disabled = !!reachedEnd;
                loadMoreBtn.textContent = reachedEnd ? '已顯示全部搜尋結果' : '載入更多搜尋結果';
            }
        }

        if (list.length === 0) {
            grid.innerHTML = `
                <div class="v2-empty-state col-span-full">
                    <p class="text-base font-medium text-slate-200 mb-1">找不到符合條件的影片</p>
                    <p class="text-sm text-slate-400 mb-4">請嘗試縮短關鍵字、清除部分篩選條件，或於設定頁啟用更多影片來源。</p>
                    <button type="button" class="v2-btn-secondary" onclick="VantvApp.clearSearchFilters()">清除所有篩選</button>
                </div>
            `;
            return;
        }

        groups.forEach(g => g.sources.forEach(it => {
            registerItem(it);
            sourceGroups.set(it.id, g.sources);
        }));
        grid.innerHTML = groups.map(({ primary, sources }) => renderMediaCard(primary, {
            showPublishDate: searchState.sort === 'published_at',
            showSeriesStatus: primary.media_type === 'series',
            sourceCount: sources.length
        })).join('');
    }

    function updateSearchFilter(key, val) {
        searchState[key] = val;
        renderSearchShell();
        executeSearch(false);
    }

    function clearSearchFilters() {
        searchState.q = '';
        searchState.type = '';
        searchState.country = '';
        searchState.year = '';
        searchState.genre = '';
        searchState.minRating = '';
        searchState.sort = 'published_at';
        renderSearchShell();
        executeSearch(false);
    }

    // =========================================================================
    // 9. SETTINGS VIEW (Preserves 100% of existing #page-settings!)
    // =========================================================================
    function showSettingsView(show) {
        const appRoot = document.getElementById('v2AppRoot');
        const settingsEl = document.getElementById('page-settings');
        if (appRoot) appRoot.classList.toggle('hidden', show);
        if (settingsEl) settingsEl.classList.toggle('hidden', !show);
    }

    // --- Main Route Dispatcher ---
    function renderRoute(route) {
        updateActiveNavIndicators(route.page);
        if (route.page === 'settings') {
            showSettingsView(true);
            document.title = '設定 - VANTV';
            return;
        }
        showSettingsView(false);

        switch (route.page) {
            case 'home':
                document.title = 'VANTV — 沉浸式影視串流平台';
                loadHomeView();
                break;
            case 'movies':
                document.title = '電影 - VANTV';
                loadMoviesView(false);
                break;
            case 'series': {
                document.title = '電視劇 - VANTV';
                const reqPlatform = typeof route.query.platform === 'string' ? route.query.platform : '';
                const validPlatforms = (window.VantvData.SERIES_PLATFORMS || []).map(p => p.slug);
                seriesState.platform = validPlatforms.includes(reqPlatform) ? reqPlatform : '';
                loadSeriesView(false);
                break;
            }
            case 'shortdrama':
                document.title = '紅果短劇專區 - VANTV';
                loadShortDramaView(false);
                break;
            case 'variety':
                document.title = '綜藝專區 - VANTV';
                loadVarietyView(false);
                break;
            case 'anime':
                document.title = '動漫專區 - VANTV';
                loadAnimeView(false);
                break;
            case 'documentary':
                document.title = '紀錄片專區 - VANTV';
                loadDocumentaryView(false);
                break;
            case 'country':
                document.title = '國家地區 - VANTV';
                loadCountryView(route.param);
                break;
            case 'ranking': {
                document.title = '排行榜 - VANTV';
                if (route.query.type) rankingState.mediaType = route.query.type;
                const requestedTab = route.query.tab || rankingState.tab;
                rankingState.tab = normalizeRankingTab(requestedTab);
                rankingState.region = normalizeRankingRegion(route.query.region || '');
                rankingState.year = route.query.year || '';
                if ((route.query.tab && route.query.tab !== rankingState.tab) || (route.query.region && route.query.region !== rankingState.region)) {
                    syncRankingUrl();
                }
                loadRankingView(false);
                break;
            }
            case 'mylist':
                document.title = '我的片單 - VANTV';
                if (route.param === 'history') myListState.tab = 'history';
                renderMyListView();
                break;
            case 'downloads':
                document.title = '下載專區 - VANTV';
                renderDownloadsView();
                break;
            case 'search':
                document.title = '搜尋 - VANTV';
                searchState.q = route.query.q || '';
                searchState.type = route.query.type || '';
                searchState.country = route.query.country || '';
                searchState.year = route.query.year || '';
                searchState.genre = route.query.genre || '';
                searchState.minRating = route.query.minRating || '';
                searchState.sort = route.query.sort || 'published_at';
                renderSearchShell();
                executeSearch();
                break;
            default:
                document.title = 'VANTV — 沉浸式影視串流平台';
                loadHomeView();
                break;
        }
    }

    // =========================================================================
    // 7C. HONGGUO SHORT DRAMA SECTION (/shortdrama)
    // =========================================================================
    const SHORT_DRAMA_TABS = [
        { key: 'all', label: '全部熱播' },
        { key: 'reversal', label: '反轉爽劇' },
        { key: 'modern', label: '現代都市' },
        { key: 'costume', label: '古裝仙俠' },
        { key: 'romance', label: '女頻戀愛' },
        { key: 'suspense', label: '腦洞懸疑' },
        { key: 'timeshift', label: '年代穿越' }
    ];

    const shortDramaState = {
        tab: 'all',
        page: 1,
        items: [],
        keyword: '',
        loading: false
    };

    function renderShortDramaShell() {
        const root = document.getElementById('v2AppRoot');
        if (!root) return;
        root.innerHTML = `
            <div class="v2-container py-6">
                <div class="v2-section-header flex-wrap gap-3">
                    <div>
                        <h1 class="v2-section-title" style="font-size:22px;">紅果短劇專區</h1>
                        <p class="text-xs text-slate-400 mt-1">每日同步更新 · 聚合多站高清短劇直連（反轉爽劇、現代都市、古裝仙俠、女頻戀愛、腦洞懸疑）</p>
                    </div>
                    <div class="flex items-center gap-2">
                        <input type="search" value="${esc(shortDramaState.keyword)}" placeholder="篩選短劇名稱..."
                               oninput="VantvApp.filterShortDrama(this.value)"
                               class="px-3 py-1.5 text-xs rounded-lg bg-[#0d1526] border border-slate-700/60 text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-400 w-44 max-w-full">
                        <button type="button" class="v2-tab" onclick="VantvApp.loadShortDramaView(false)">⟳ 刷新</button>
                    </div>
                </div>

                <div class="v2-tabs mb-5">
                    ${SHORT_DRAMA_TABS.map(t => `
                        <button type="button" class="v2-tab ${shortDramaState.tab === t.key ? 'active' : ''}" onclick="VantvApp.setShortDramaTab('${t.key}')">${t.label}</button>
                    `).join('')}
                </div>

                <div id="v2ShortDramaGrid" class="v2-poster-grid">${renderSkeletonCards(12, false)}</div>
                <div id="v2ShortDramaFooter" class="mt-6 text-center"></div>
            </div>
        `;
    }

    function renderShortDramaGrid() {
        const grid = document.getElementById('v2ShortDramaGrid');
        const footer = document.getElementById('v2ShortDramaFooter');
        if (!grid) return;

        const kw = foldText(shortDramaState.keyword.trim());
        const visible = kw
            ? shortDramaState.items.filter(it => foldText(it.title).includes(kw))
            : shortDramaState.items;

        if (visible.length === 0) {
            grid.innerHTML = kw
                ? `<div class="v2-empty-state col-span-full">找不到符合「${esc(shortDramaState.keyword)}」的短劇，可點此 <button type="button" class="text-sky-400 underline" onclick="VantvApp.navigate('search', '', { q: '${esc(shortDramaState.keyword).replace(/'/g, "\\'")}' })">全站搜尋</button></div>`
                : `<div class="v2-empty-state col-span-full">此子分類暫無短劇資料，請切換其他分類或點「刷新」重試</div>`;
        } else {
            grid.innerHTML = visible.map(item => renderMediaCard(item, { showSeriesStatus: true })).join('');
        }

        if (footer) {
            footer.innerHTML = shortDramaState.items.length > 0
                ? `<button type="button" class="v2-btn-secondary" ${shortDramaState.loading ? 'disabled' : ''} onclick="VantvApp.loadShortDramaView(true)">${shortDramaState.loading ? '載入中...' : '載入更多短劇'}</button>`
                : '';
        }
    }

    async function loadShortDramaView(append = false) {
        if (!append) {
            shortDramaState.page = 1;
            shortDramaState.items = [];
            renderShortDramaShell();
        } else {
            if (shortDramaState.loading) return;
            shortDramaState.page += 1;
        }
        shortDramaState.loading = true;
        if (append) renderShortDramaGrid();

        try {
            const fetched = await window.VantvData.fetchShortDramaFeed({
                subTab: shortDramaState.tab,
                page: shortDramaState.page,
                maxSources: 3
            });
            if (append) {
                const existingIds = new Set(shortDramaState.items.map(x => x.id));
                const next = (fetched || []).filter(x => !existingIds.has(x.id));
                shortDramaState.items = [...shortDramaState.items, ...next];
            } else {
                shortDramaState.items = fetched || [];
            }
        } catch (e) {
            console.warn('[VantvApp] loadShortDramaView failed:', e);
        } finally {
            shortDramaState.loading = false;
            renderShortDramaGrid();
        }
    }

    function setShortDramaTab(tab) {
        if (shortDramaState.tab === tab && shortDramaState.items.length > 0) return;
        shortDramaState.tab = tab;
        loadShortDramaView(false);
    }

    function filterShortDrama(val) {
        shortDramaState.keyword = val || '';
        renderShortDramaGrid();
    }

    function initVantv2App() {
        // Override legacy navigateToTab / fillAndSearchWithDouban so existing helpers route smoothly into VANTV 2.0
        window.navigateToTab = function (tabId) {
            const map = {
                home: ['home', ''],
                search: ['search', ''],
                filter: ['movies', ''],
                history: ['mylist', 'history'],
                settings: ['settings', ''],
                movies: ['movies', ''],
                series: ['series', ''],
                shortdrama: ['shortdrama', ''],
                variety: ['variety', ''],
                anime: ['anime', ''],
                documentary: ['documentary', ''],
                country: ['country', ''],
                ranking: ['ranking', ''],
                mylist: ['mylist', ''],
                downloads: ['downloads', '']
            };
            const target = map[tabId] || ['home', ''];
            navigate(target[0], target[1]);
        };

        window.fillAndSearchWithDouban = function (title) {
            navigate('search', '', { q: title });
        };

        window.addEventListener('popstate', () => {
            currentRoute = parseCurrentUrl();
            renderRoute(currentRoute);
        });

        window.addEventListener('vantv:downloads-updated', () => {
            if (isDownloadsPage()) {
                renderDownloadsActiveTasks();
            }
        });

        window.addEventListener('vantv:downloads-completed', () => {
            if (isDownloadsPage()) {
                refreshDownloadedVideos();
            }
        });

        currentRoute = parseCurrentUrl();
        renderRoute(currentRoute);
    }

    function handleHardwareBack() {
        const offlineOverlay = document.getElementById('v2OfflinePlayerOverlay');
        if (offlineOverlay) {
            closeOfflinePlayer();
            return true;
        }
        const modal = document.getElementById('modal');
        if (modal && !modal.classList.contains('hidden')) {
            if (typeof closeModal === 'function') closeModal();
            else modal.classList.add('hidden');
            return true;
        }
        const mobileMenu = document.getElementById('v2MobileMenuPanel');
        if (mobileMenu && !mobileMenu.classList.contains('hidden')) {
            closeMobileMenu();
            return true;
        }
        if (currentRoute && currentRoute.page && currentRoute.page !== 'home') {
            navigate('home');
            return true;
        }
        return false;
    }

    window.VantvApp = {
        init: initVantv2App,
        navigate,
        handleHardwareBack,
        refreshCatalog,
        toggleMobileMenu,
        closeMobileMenu,
        openItem,
        toggleSave,
        selectHero: renderHeroBanner,
        switchHomeAnimeTab,
        switchHomeRankingType,
        switchHomeRankingTab,
        openFullRanking,
        updateMovieFilter,
        resetMovieFilters,
        loadMoreMovies: () => loadMoviesView(true),
        updateSeriesFilter,
        resetSeriesFilters,
        loadMoreSeries: () => loadSeriesView(true),
        retrySeriesLoad: () => loadSeriesView(seriesState.items.length > 0),
        setShortDramaTab,
        loadShortDramaView,
        filterShortDrama,
        updateVarietyFilter,
        resetVarietyFilters,
        loadMoreVariety: () => loadVarietyView(true),
        setAnimeTab,
        loadAnimeView,
        loadDocumentaryView,
        updateCountryFilter,
        setRankingType,
        setRankingTab,
        setRankingRegion,
        setRankingYear,
        loadMoreRanking,
        retryRankingLoad: () => loadRankingView(rankingState.items.length > 0),
        setMyListTab,
        renderMyListView,
        isDownloadsPage,
        renderDownloadsView,
        refreshDownloadedVideos,
        playOfflineVideo,
        openOfflineVideoExternal,
        closeOfflinePlayer,
        seekOfflineVideo,
        skipOfflineIntro,
        cycleOfflineSpeed,
        toggleOfflineFullscreen,
        removeOfflineVideo,
        filterOfflineVideos,
        onSearchInput,
        cancelSearchDebounce,
        executeSearch,
        loadMoreSearch,
        updateSearchFilter,
        clearSearchFilters
    };

    document.addEventListener('DOMContentLoaded', () => {
        // Fallback if app_init.js has not initialized VantvApp yet (e.g., pure web without Tauri)
        setTimeout(() => {
            if (!window._vantv2Initialized) {
                window._vantv2Initialized = true;
                initVantv2App();
            }
        }, 500);
    });
})();
