// VANTV 2.0 Unified Real-Data Service, Normalization, Caching & My List Store
(function () {
    const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
    const memoryCache = new Map();
    const inflightCache = new Map();
    const sourceCategoryCache = new Map();

    const MY_LIST_STORAGE_KEY = 'vantv_my_list';

    const COUNTRIES = [
        { slug: 'taiwan', name: '台灣', flag: '🇹🇼', apiKeywords: ['台湾', '台灣', '中国台湾', '中國台灣'], doubanCountry: '台湾' },
        { slug: 'china', name: '中國', flag: '🇨🇳', apiKeywords: ['中国大陆', '中國大陸', '大陆', '大陸', '内地', '內地', '国产', '國產', '华语', '華語', '中国'], doubanCountry: '中国大陆' },
        { slug: 'usa', name: '美國', flag: '🇺🇸', apiKeywords: ['美国', '美國', '欧美', '歐美', 'USA', 'US'], doubanCountry: '美国' },
        { slug: 'japan', name: '日本', flag: '🇯🇵', apiKeywords: ['日本', '日剧', '日漫', 'Japan'], doubanCountry: '日本' },
        { slug: 'korea', name: '韓國', flag: '🇰🇷', apiKeywords: ['韩国', '韓國', '韩剧', '韓劇', 'Korea'], doubanCountry: '韩国' },
        { slug: 'hongkong', name: '香港', flag: '🇭🇰', apiKeywords: ['香港', '中国香港', '中國香港', '港剧', '港劇'], doubanCountry: '香港' },
        { slug: 'uk', name: '英國', flag: '🇬🇧', apiKeywords: ['英国', '英國', '英剧', '英劇', 'UK'], doubanCountry: '英国' },
        { slug: 'france', name: '法國', flag: '🇫🇷', apiKeywords: ['法国', '法國', 'France'], doubanCountry: '法国' },
        { slug: 'other', name: '其他國家', flag: '🌍', apiKeywords: ['泰国', '泰國', '印度', '德国', '德國', '西班牙', '意大利', '俄罗斯', '俄羅斯', '加拿大', '澳大利亚', '澳洲', '海外'], doubanCountry: '' }
    ];

    const GENRE_LIST = [
        { label: '劇情', match: ['剧情', '劇情'] },
        { label: '動作', match: ['动作', '動作'] },
        { label: '喜劇', match: ['喜剧', '喜劇'] },
        { label: '愛情', match: ['爱情', '愛情'] },
        { label: '科幻', match: ['科幻'] },
        { label: '懸疑', match: ['悬疑', '懸疑'] },
        { label: '犯罪', match: ['犯罪'] },
        { label: '驚悚', match: ['惊悚', '驚悚'] },
        { label: '恐怖', match: ['恐怖'] },
        { label: '奇幻', match: ['奇幻', '魔幻'] },
        { label: '冒險', match: ['冒险', '冒險'] },
        { label: '戰爭', match: ['战争', '戰爭'] },
        { label: '歷史', match: ['历史', '歷史', '古装', '古裝'] },
        { label: '武俠', match: ['武侠', '武俠'] },
        { label: '家庭', match: ['家庭'] },
        { label: '動畫', match: ['动画', '動畫', '动漫', '動漫'] },
        { label: '紀錄片', match: ['纪录', '紀錄', '记录', '記錄'] },
        { label: '災難', match: ['灾难', '災難'] }
    ];

    // 依當年自動產生，跨年不用改程式
    const YEAR_OPTIONS = [
        { label: '全部年份', value: '' },
        ...Array.from({ length: new Date().getFullYear() - 2019 }, (_, i) => {
            const y = String(new Date().getFullYear() - i);
            return { label: y, value: y, range: `${y},${y}` };
        }),
        { label: '2010年代', value: '2010s', range: '2010,2019' },
        { label: '2000年代', value: '2000s', range: '2000,2009' },
        { label: '更早', value: 'older', range: '1900,1999' }
    ];

    const SERIES_PLATFORMS = [
        { slug: '', label: '全部平台', shortLabel: '全部', doubanTag: '' },
        { slug: 'netflix', label: '網飛 Netflix', shortLabel: 'Netflix', doubanTag: 'Netflix' },
        { slug: 'iqiyi', label: '愛奇藝', shortLabel: '愛奇藝', doubanTag: '爱奇艺' },
        { slug: 'tencent', label: '騰訊視頻', shortLabel: '騰訊視頻', doubanTag: '腾讯视频' },
        { slug: 'youku', label: '優酷', shortLabel: '優酷', doubanTag: '优酷' },
        { slug: 'mango', label: '芒果TV', shortLabel: '芒果TV', doubanTag: '芒果TV' },
        { slug: 'disney', label: 'Disney+', shortLabel: 'Disney+', doubanTag: 'Disney+' }
    ];

    const RANKING_TYPES = [
        { slug: 'all', label: '全部綜合', shortLabel: '全部', doubanTag: '' },
        { slug: 'movie', label: '電影榜', shortLabel: '電影', doubanTag: '电影' },
        { slug: 'series', label: '電視劇榜', shortLabel: '電視劇', doubanTag: '电视剧' },
        { slug: 'anime', label: '動漫榜', shortLabel: '動漫', doubanTag: '动画' },
        { slug: 'documentary', label: '紀錄片榜', shortLabel: '紀錄片', doubanTag: '纪录片' },
        { slug: 'variety', label: '綜藝榜', shortLabel: '綜藝', doubanTag: '综艺' }
    ];

    const RANKING_REGIONS = [
        { slug: '', label: '全部地區', doubanCountries: [''] },
        { slug: 'chinese', label: '華語', doubanCountries: ['中国大陆', '中国香港', '中国台湾'] },
        { slug: 'western', label: '歐美', doubanCountries: ['欧美'] },
        { slug: 'jpkr', label: '日韓', doubanCountries: ['日本', '韩国'] }
    ];

    const BANNED_ADULT_KEYWORDS = [
        '伦理片', '倫理片', '福利', '里番动漫', '门事件', '萝莉少女', '制服诱惑',
        '国产传媒', 'cosplay', '黑丝诱惑', '无码', '日本无码', '有码', '日本有码',
        'SWAG', '网红主播', '色情片', '同性片', '福利视频', '福利片', '情色'
    ];

    function getInvoke() {
        if (window.VanTVDownload && typeof window.VanTVDownload.getTauriInvoke === 'function') {
            return window.VanTVDownload.getTauriInvoke();
        }
        if (typeof tauriConstants !== 'undefined' && tauriConstants.invoke) {
            return tauriConstants.invoke;
        }
        return null;
    }

    async function httpGetJson(url, headers = {}, timeoutSecs = 12) {
        const cacheKey = `http:${url}`;
        const cached = memoryCache.get(cacheKey);
        if (cached && (Date.now() - cached.ts) < CACHE_TTL_MS) {
            return cached.data;
        }
        if (inflightCache.has(cacheKey)) {
            return inflightCache.get(cacheKey);
        }

        const promise = (async () => {
            const invoke = getInvoke();
            let textBody = '';
            if (invoke) {
                const res = await invoke('make_http_request', {
                    options: {
                        url,
                        method: 'GET',
                        headers: {
                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
                            'Accept': 'application/json, text/plain, */*',
                            ...headers
                        },
                        timeout_secs: timeoutSecs
                    }
                });
                if (!(res && res.status >= 200 && res.status < 300)) {
                    throw new Error(`HTTP ${res ? res.status : 'unknown'}`);
                }
                textBody = res.body || '';
            } else {
                const targetUrl = (typeof window !== 'undefined' && window.location.protocol.startsWith('http') && !url.startsWith('/'))
                    ? `/proxy/${encodeURIComponent(url)}`
                    : url;
                const resp = await fetch(targetUrl);
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                textBody = await resp.text();
            }

            const json = JSON.parse(textBody);
            if (memoryCache.size > 240) {
                const firstKey = memoryCache.keys().next().value;
                if (firstKey) memoryCache.delete(firstKey);
            }
            memoryCache.set(cacheKey, { ts: Date.now(), data: json });
            return json;
        })();

        inflightCache.set(cacheKey, promise);
        try {
            return await promise;
        } finally {
            inflightCache.delete(cacheKey);
        }
    }

    function getActiveVodSources() {
        const sources = [];
        const activeIds = (typeof selectedAPIs !== 'undefined' && Array.isArray(selectedAPIs) && selectedAPIs.length > 0)
            ? selectedAPIs
            : ['ruyi', 'bfzy', 'dyttzy'];

        // Put ruyi / bfzy first because they expose full MacCMS metadata (vod_time_add, vod_pubdate, vod_isend, vod_actor, vod_director)
        const priority = ['ruyi', 'bfzy', 'tyyszy', 'xiaomaomi', 'dyttzy'];
        const orderedIds = [
            ...priority.filter(id => activeIds.includes(id)),
            ...activeIds.filter(id => !priority.includes(id))
        ];

        for (const id of orderedIds) {
            if (id.startsWith('custom_')) {
                const idx = id.replace('custom_', '');
                const customApi = (typeof getCustomApiInfo === 'function') ? getCustomApiInfo(idx) : null;
                if (customApi && customApi.url) {
                    sources.push({ code: id, name: customApi.name || '自訂片源', api: customApi.url.replace(/\/$/, ''), api_url: customApi.url });
                }
            } else if (typeof API_SITES !== 'undefined' && API_SITES[id]) {
                sources.push({ code: id, name: API_SITES[id].name, api: API_SITES[id].api.replace(/\/$/, '') });
            }
        }
        return sources;
    }

    function classifyMediaType(typeName, typeId1, typeId, vodClass, vodRemarks) {
        const tn = String(typeName || '').toLowerCase();
        const vc = String(vodClass || '').toLowerCase();

        if (/纪录|記錄|记录|紀錄/.test(tn) || /纪录片|紀錄片/.test(vc)) {
            return 'documentary';
        }
        if (/综艺|綜藝|真人秀|脱口秀|脫口秀/.test(tn) || /综艺|綜藝|真人秀|脱口秀|脫口秀/.test(vc) || Number(typeId1) === 3 || Number(typeId) === 3) {
            return 'variety';
        }
        if (/动漫|動漫|动画|動畫|番剧|番劇|少儿/.test(tn) || Number(typeId1) === 4 || Number(typeId) === 4) {
            return 'anime';
        }
        if (/剧|劇|连续|連續|短剧|短劇/.test(tn) || Number(typeId1) === 2 || Number(typeId) === 2) {
            return 'series';
        }
        if (/电影|電影|片$/.test(tn) || Number(typeId1) === 1 || Number(typeId) === 1) {
            // Double check if remarks clearly indicate multi-episode TV series
            if (/更新至第\d+集|第\d+集|全\d+集/.test(String(vodRemarks || '')) && !/电影|電影/.test(tn)) {
                return 'series';
            }
            return 'movie';
        }
        if (/更新至|全\d+集|第\d+集/.test(String(vodRemarks || ''))) {
            return 'series';
        }
        return 'movie';
    }

    function detectAnimeSubType(item) {
        const tn = String(item.type_name || '');
        const rem = String(item.latest_episode_label || item.vod_remarks || '');
        const total = Number(item.episode_count || 0);
        if (/电影|電影|剧场版|劇場版/.test(tn) || /剧场版|劇場版/.test(item.title || '')) {
            return 'anime_movie';
        }
        if (total <= 1 && /HD|BD|TC|正片|超清|高清/i.test(rem) && !/集|话|話/.test(rem)) {
            return 'anime_movie';
        }
        return 'anime_series';
    }

    function parseYear(val) {
        const m = String(val || '').match(/(19\d{2}|20\d{2})/);
        return m ? parseInt(m[1], 10) : 0;
    }

    function parseReleaseTimestamp(pubdate, year) {
        const str = String(pubdate || '');
        const ymd = str.match(/(19\d{2}|20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
        if (ymd) {
            const ts = Date.parse(`${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}T00:00:00Z`);
            if (Number.isFinite(ts)) return ts;
        }
        const y = parseYear(pubdate) || parseYear(year);
        return y ? Date.UTC(y, 0, 1) : 0;
    }

    function parseDateMs(str) {
        if (!str) return 0;
        if (typeof str === 'number') {
            return str > 1e12 ? str : str * 1000;
        }
        const ts = Date.parse(String(str).trim().replace(' ', 'T'));
        return Number.isFinite(ts) ? ts : 0;
    }

    function normalizeCountryLabel(rawArea) {
        const area = String(rawArea || '').trim();
        if (!area) return '';
        for (const c of COUNTRIES) {
            if (c.slug === 'other') continue;
            if (c.apiKeywords.some(k => area.toLowerCase().includes(k.toLowerCase()))) {
                return c.name;
            }
        }
        return area.split(/[,，/\s]+/)[0];
    }

    function normalizeGenres(rawClass, rawTypeName) {
        const combined = `${rawClass || ''},${rawTypeName || ''}`;
        const parts = combined.split(/[,，/\s]+/).map(s => s.trim()).filter(Boolean);
        const mapped = [];
        for (const p of parts) {
            const found = GENRE_LIST.find(g => g.match.some(m => p.includes(m)));
            if (found && !mapped.includes(found.label)) {
                mapped.push(found.label);
            }
        }
        return mapped;
    }

    function cleanHtmlText(str) {
        return String(str || '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function parseRealRating(doubanScore, vodScore) {
        const d = parseFloat(doubanScore);
        if (Number.isFinite(d) && d > 0 && d <= 10) return Number(d.toFixed(1));
        const s = parseFloat(vodScore);
        if (Number.isFinite(s) && s > 0 && s <= 10) return Number(s.toFixed(1));
        return null;
    }

    function parseRealHits(hits) {
        const n = parseInt(hits, 10);
        return Number.isFinite(n) && n > 0 ? n : null;
    }

    function parseSeriesStatus(vodIsEnd, vodRemarks, mediaType) {
        if (mediaType !== 'series' && mediaType !== 'anime') return null;
        const rem = String(vodRemarks || '');
        if (/已完结|已完結|全\d+集|完结|完結/.test(rem) || Number(vodIsEnd) === 1) {
            return 'completed';
        }
        if (/更新至|连载|連載|第\d+集/.test(rem) || Number(vodIsEnd) === 0) {
            return 'ongoing';
        }
        return null;
    }

    function normalizeVodItem(raw, source) {
        const mediaType = classifyMediaType(raw.type_name, raw.type_id_1, raw.type_id, raw.vod_class, raw.vod_remarks);
        const updatedAt = parseDateMs(raw.vod_time);
        const publishedAt = raw.vod_time_add ? parseDateMs(Number(raw.vod_time_add)) : updatedAt;
        const releaseYear = parseYear(raw.vod_year) || parseYear(raw.vod_pubdate);
        const releaseDateMs = parseReleaseTimestamp(raw.vod_pubdate, raw.vod_year);
        const releaseDateStr = raw.vod_pubdate ? String(raw.vod_pubdate).replace(/\(.*?\)/g, '').trim() : (releaseYear ? String(releaseYear) : '');
        const remarks = String(raw.vod_remarks || '').trim();
        const epMatch = remarks.match(/(\d+)/);
        const episodeCount = Number(raw.vod_total) > 0 ? Number(raw.vod_total) : (epMatch ? parseInt(epMatch[1], 10) : null);

        return {
            id: `${source.code}:${raw.vod_id}`,
            vod_id: String(raw.vod_id || ''),
            title: String(raw.vod_name || '未命名影片').trim(),
            original_title: String(raw.vod_en || '').trim(),
            aliases: String(raw.vod_sub || '').trim(),
            description: cleanHtmlText(raw.vod_blurb || raw.vod_content || ''),
            poster_url: (raw.vod_pic && String(raw.vod_pic).startsWith('http')) ? String(raw.vod_pic) : 'image/nomedia.png',
            backdrop_url: (raw.vod_pic_slide && String(raw.vod_pic_slide).startsWith('http')) ? String(raw.vod_pic_slide) : ((raw.vod_pic && String(raw.vod_pic).startsWith('http')) ? String(raw.vod_pic) : 'image/nomedia.png'),
            media_type: mediaType,
            type_name: String(raw.type_name || ''),
            country: normalizeCountryLabel(raw.vod_area),
            country_raw: String(raw.vod_area || ''),
            genres: normalizeGenres(raw.vod_class, raw.type_name),
            genres_raw: String(raw.vod_class || ''),
            release_date: releaseDateStr,
            release_date_ms: releaseDateMs,
            release_year: releaseYear,
            published_at: publishedAt || updatedAt,
            updated_at: updatedAt || publishedAt,
            latest_episode_at: (mediaType === 'series' || mediaType === 'anime') ? (updatedAt || publishedAt) : 0,
            rating: parseRealRating(raw.vod_douban_score, raw.vod_score),
            view_count: parseRealHits(raw.vod_hits),
            status: 'published',
            episode_count: episodeCount,
            latest_episode_label: remarks,
            series_status: parseSeriesStatus(raw.vod_isend, remarks, mediaType),
            actors: String(raw.vod_actor || '').split(/[,，/]/).map(s => s.trim()).filter(Boolean),
            directors: String(raw.vod_director || '').split(/[,，/]/).map(s => s.trim()).filter(Boolean),
            source_code: source.code,
            source_name: source.name,
            api_url: source.api_url || '',
            provider: 'vod'
        };
    }

    function parseExactSingleYear(val) {
        const s = String(val || '').trim();
        if (!s) return 0;
        const rangeMatch = s.match(/^(\d{4})\s*,\s*(\d{4})$/);
        if (rangeMatch) {
            return rangeMatch[1] === rangeMatch[2] ? parseInt(rangeMatch[1], 10) : 0;
        }
        return /^\d{4}$/.test(s) ? parseInt(s, 10) : 0;
    }

    function normalizeDoubanItem(raw, mediaTypeHint = 'movie', countryHint = '', genreHint = '', yearHint = 0, platformHint = '') {
        let cover = raw.cover || raw.cover_url || 'image/nomedia.png';
        if (cover && cover.includes('doubanio.com')) {
            cover = cover.replace(/@.*?$/, '');
        }
        const rateNum = parseFloat(raw.rate);
        const rating = (Number.isFinite(rateNum) && rateNum > 0) ? Number(rateNum.toFixed(1)) : null;
        const epInfo = String(raw.episodes_info || '').trim();
        let mediaType = mediaTypeHint;
        if (!mediaType || mediaType === 'all') {
            mediaType = epInfo ? 'series' : 'movie';
        }
        const releaseYear = parseYear(raw.release_date) || parseYear(raw.year) || parseExactSingleYear(yearHint);
        const releaseDateMs = parseReleaseTimestamp(raw.release_date, releaseYear);
        const typeLabelMap = {
            movie: '電影',
            series: '電視劇',
            anime: '動漫',
            documentary: '紀錄片',
            variety: '綜藝'
        };

        return {
            id: `douban:${raw.id || raw.title}`,
            vod_id: '',
            title: String(raw.title || '未命名影片').trim(),
            original_title: '',
            aliases: '',
            description: Array.isArray(raw.casts) && raw.casts.length > 0
                ? `主演：${raw.casts.slice(0, 4).join(' / ')}`
                : '',
            poster_url: cover,
            backdrop_url: cover,
            media_type: mediaType,
            type_name: typeLabelMap[mediaType] || '影視',
            platform: platformHint || '',
            year_range_hint: typeof yearHint === 'string' ? yearHint : '',
            country: countryHint || '',
            country_raw: countryHint || '',
            genres: genreHint ? [genreHint] : [],
            genres_raw: genreHint || '',
            release_date: raw.release_date || (releaseYear ? String(releaseYear) : ''),
            release_date_ms: releaseDateMs,
            release_year: releaseYear,
            published_at: 0,
            updated_at: 0,
            latest_episode_at: 0,
            rating,
            view_count: null,
            status: 'published',
            episode_count: null,
            latest_episode_label: epInfo,
            series_status: epInfo ? (/全\d+|完结|完結/.test(epInfo) ? 'completed' : 'ongoing') : null,
            actors: Array.isArray(raw.casts) ? raw.casts : [],
            directors: Array.isArray(raw.directors) ? raw.directors : [],
            source_code: 'douban',
            source_name: platformHint || '豆瓣',
            api_url: '',
            provider: 'douban'
        };
    }

    function isAdultItem(item) {
        if (localStorage.getItem('yellowFilterEnabled') !== 'true') return false;
        const text = `${item.type_name || ''} ${item.genres_raw || ''} ${item.title || ''}`;
        return BANNED_ADULT_KEYWORDS.some(k => text.includes(k));
    }

    function clearAllCaches() {
        memoryCache.clear();
        inflightCache.clear();
        sourceCategoryCache.clear();
        try {
            for (let i = sessionStorage.length - 1; i >= 0; i--) {
                const key = sessionStorage.key(i);
                if (key && (key.startsWith('douban_api_cache_') || key.startsWith('doubanCache_'))) {
                    sessionStorage.removeItem(key);
                }
            }
        } catch (_) { /* ignore */ }
    }

    async function getSourceCategories(source) {
        if (sourceCategoryCache.has(source.code)) {
            return sourceCategoryCache.get(source.code);
        }
        try {
            const data = await httpGetJson(`${source.api}/api.php/provide/vod/?ac=list`, {}, 8);
            const classes = Array.isArray(data.class) ? data.class : [];
            const leafBuckets = { movie: [], series: [], anime: [], documentary: [], variety: [] };
            const parentFallbacks = { movie: [], series: [], anime: [], documentary: [], variety: [] };
            const shortDramaMap = {
                all: [],
                reversal: [],
                modern: [],
                costume: [],
                romance: [],
                suspense: [],
                timeshift: []
            };

            // Identify parent IDs that have children so we NEVER query empty parent containers (e.g., t=1 returning 1998 orphan)
            const parentIdsWithChildren = new Set();
            for (const c of classes) {
                const pid = Number(c.type_pid || 0);
                if (pid > 0) parentIdsWithChildren.add(pid);
            }

            // Determine top-level parent IDs by name
            let movieParentId = 1, seriesParentId = 2, varietyParentId = 3, animeParentId = 4, shortDramaParentId = -1;
            for (const c of classes) {
                const pid = Number(c.type_pid || 0);
                const id = Number(c.type_id);
                const name = String(c.type_name || '');
                if (pid === 0) {
                    if (/电影|電影/.test(name)) movieParentId = id;
                    else if (/连续|連續|电视|電視/.test(name)) seriesParentId = id;
                    else if (/综艺|綜藝/.test(name)) varietyParentId = id;
                    else if (/动漫|動漫|动画|動畫/.test(name)) animeParentId = id;
                    else if (/短剧|短劇|爽文/.test(name)) shortDramaParentId = id;
                }
            }

            for (const c of classes) {
                const name = String(c.type_name || '');
                const pid = Number(c.type_pid || 0);
                const id = Number(c.type_id);
                if (!id) continue;
                if (/福利|伦理|倫理|里番|擦边|擦邊|解说|解說|预告|預告|体育|體育|足球|篮球/.test(name)) continue;

                const isContainerParent = pid === 0 && parentIdsWithChildren.has(id);

                // Short drama / Hongguo-style short drama detection (kept strictly separate from movies/series)
                const isShortDramaCat = (shortDramaParentId > 0 && pid === shortDramaParentId)
                    || /短剧|短劇|爽文|反转爽|反轉爽|现代都市|現代都市|都市脑洞|都市腦洞|古装仙侠|古裝仙俠|女频恋爱|女頻戀愛|脑洞悬疑|腦洞懸疑|年代穿越|成长逆袭|成長逆襲/.test(name);

                if (isShortDramaCat) {
                    if (!isContainerParent) {
                        if (/反转|反轉|逆袭|逆襲/.test(name)) shortDramaMap.reversal.push(id);
                        if (/现代都市|現代都市|都市/.test(name)) shortDramaMap.modern.push(id);
                        if (/古装|古裝|仙侠|仙俠/.test(name)) shortDramaMap.costume.push(id);
                        if (/女频|女頻|恋爱|戀愛|甜宠|甜寵/.test(name)) shortDramaMap.romance.push(id);
                        if (/脑洞|腦洞|悬疑|懸疑/.test(name)) shortDramaMap.suspense.push(id);
                        if (/年代|穿越/.test(name)) shortDramaMap.timeshift.push(id);
                        shortDramaMap.all.push(id);
                    } else if (shortDramaMap.all.length === 0) {
                        shortDramaMap.all.push(id);
                    }
                    continue;
                }

                if (/纪录|記錄|记录|紀錄/.test(name)) {
                    leafBuckets.documentary.push({ id, name, priority: 10 });
                } else if (/综艺|綜藝/.test(name) || pid === varietyParentId) {
                    const target = isContainerParent ? parentFallbacks.variety : leafBuckets.variety;
                    const prio = /大陆|大陸|国产|國產/.test(name) ? 10 : (/港台|台湾|台灣/.test(name) ? 9 : (/日韩|日韓|韩国|韓國|日本/.test(name) ? 8 : (/欧美|歐美/.test(name) ? 7 : 5)));
                    target.push({ id, name, priority: prio });
                } else if (/动漫|動漫|动画|動畫|番剧|番劇/.test(name) || pid === animeParentId) {
                    const target = isContainerParent ? parentFallbacks.anime : leafBuckets.anime;
                    const prio = /日韩|日韓|日本/.test(name) ? 10 : (/国产|國產|大陆|大陸/.test(name) ? 9 : (/欧美|歐美/.test(name) ? 8 : 5));
                    target.push({ id, name, priority: prio });
                } else if (pid === seriesParentId || (/剧|劇/.test(name) && !/动漫|動漫|综艺|綜藝/.test(name))) {
                    const target = isContainerParent ? parentFallbacks.series : leafBuckets.series;
                    const prio = /国产|國產|大陆|大陸/.test(name) ? 10 : (/韩|韓/.test(name) ? 9 : (/欧美|歐美/.test(name) ? 8 : (/日/.test(name) ? 7 : (/台|港/.test(name) ? 6 : 4))));
                    target.push({ id, name, priority: prio });
                } else if (pid === movieParentId || /电影|電影|动作片|動作片|喜剧片|喜劇片|科幻片|剧情片|劇情片|爱情片|愛情片|恐怖片|战争片|戰爭片/.test(name)) {
                    const target = isContainerParent ? parentFallbacks.movie : leafBuckets.movie;
                    const prio = /动作|動作/.test(name) ? 10 : (/剧情|劇情/.test(name) ? 9 : (/喜剧|喜劇/.test(name) ? 8 : (/科幻/.test(name) ? 7 : (/爱情|愛情/.test(name) ? 6 : 5))));
                    target.push({ id, name, priority: prio });
                }
            }

            const finalize = (leafArr, fallbackArr) => {
                const chosen = leafArr.length > 0 ? leafArr : fallbackArr;
                return chosen.sort((a, b) => b.priority - a.priority).map(x => x.id);
            };

            const buckets = {
                movie: finalize(leafBuckets.movie, parentFallbacks.movie),
                series: finalize(leafBuckets.series, parentFallbacks.series),
                anime: finalize(leafBuckets.anime, parentFallbacks.anime),
                documentary: finalize(leafBuckets.documentary, parentFallbacks.documentary),
                variety: finalize(leafBuckets.variety, parentFallbacks.variety),
                shortdrama: shortDramaMap
            };

            sourceCategoryCache.set(source.code, buckets);
            return buckets;
        } catch (e) {
            console.warn(`[VantvData] Category fetch failed for ${source.code}:`, e.message);
            return {
                movie: [], series: [], anime: [], documentary: [], variety: [],
                shortdrama: { all: [], reversal: [], modern: [], costume: [], romance: [], suspense: [], timeshift: [] }
            };
        }
    }

    async function fetchShortDramaFeed({ subTab = 'all', page = 1, maxSources = 3 } = {}) {
        const allSources = getActiveVodSources();
        // Prioritize rich short-drama sources first (wujin, zuid, jisu, guangsu, hongniu, hhzy, baidu, bfzy)
        const preferredOrder = ['wujin', 'zuid', 'jisu', 'guangsu', 'hongniu', 'hhzy', 'baidu', 'bfzy', 'dyttzy', 'ikun', 'ffzy', 'mdzy', 'lzi', 'zy360', 'ruyi'];
        const sortedSources = [...allSources].sort((a, b) => {
            const ia = preferredOrder.indexOf(a.code);
            const ib = preferredOrder.indexOf(b.code);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        }).slice(0, maxSources);

        const cacheKey = `shortdrama:${subTab}:${page}:${sortedSources.map(s => s.code).join(',')}`;
        const cachedEntry = memoryCache.get(cacheKey);
        if (cachedEntry && (Date.now() - cachedEntry.ts) < CACHE_TTL_MS) {
            return cachedEntry.data;
        }

        const jobs = sortedSources.map(async (src) => {
            try {
                const cats = await getSourceCategories(src);
                const sd = cats.shortdrama || {};
                const catIds = Array.isArray(sd[subTab]) && sd[subTab].length > 0 ? sd[subTab] : (subTab === 'all' ? (sd.all || []) : []);
                if (catIds.length === 0 && subTab !== 'all') {
                    return [];
                }
                const targetIds = catIds.slice(0, subTab === 'all' ? 3 : 2);
                const perCat = await Promise.all(targetIds.map(async (catId) => {
                    try {
                        const url = `${src.api}/api.php/provide/vod/?ac=videolist&pg=${page}&t=${catId}`;
                        const data = await httpGetJson(url, {}, 9);
                        const rawList = Array.isArray(data.list) ? data.list : [];
                        return rawList.map(raw => {
                            const item = normalizeVodItem(raw, src);
                            item.media_type = 'shortdrama';
                            return item;
                        });
                    } catch (_) {
                        return [];
                    }
                }));
                return perCat.flat();
            } catch (_) {
                return [];
            }
        });

        const settled = await Promise.all(jobs);
        const dedup = new Map();
        for (const list of settled) {
            for (const item of list) {
                if (!item || !item.title) continue;
                if (isAdultItem(item) || /福利|伦理|倫理|擦边|擦邊/.test(String(item.title))) continue;
                const key = `shortdrama:${item.title.toLowerCase()}`;
                const existing = dedup.get(key);
                if (!existing || (item.published_at > existing.published_at) || (!existing.description && item.description)) {
                    dedup.set(key, item);
                }
            }
        }
        const sorted = sortMediaItems(Array.from(dedup.values()), 'published_at');
        memoryCache.set(cacheKey, { ts: Date.now(), data: sorted });
        return sorted;
    }

    async function fetchVodFeed({ mediaType = 'all', page = 1, maxSources = 2 } = {}) {
        const sources = getActiveVodSources().slice(0, maxSources);
        if (sources.length === 0) return [];

        const results = await Promise.all(sources.map(async (src) => {
            try {
                if (mediaType === 'all') {
                    const url = `${src.api}/api.php/provide/vod/?ac=videolist&pg=${page}`;
                    const data = await httpGetJson(url, {}, 12);
                    const list = Array.isArray(data.list) ? data.list : [];
                    return list
                        .map(raw => normalizeVodItem(raw, src))
                        .filter(item => !isAdultItem(item));
                }

                const cats = await getSourceCategories(src);
                const bucket = cats[mediaType] || [];
                // Query top leaf child categories in parallel (e.g., 5 movie genres, 5 series regions, 3 anime subcats)
                const maxCats = mediaType === 'movie' ? 5 : (mediaType === 'series' ? 5 : (mediaType === 'variety' ? 4 : (mediaType === 'anime' ? 3 : 2)));
                const targetIds = bucket.slice(0, maxCats);

                if (targetIds.length === 0) {
                    const url = `${src.api}/api.php/provide/vod/?ac=videolist&pg=${page}`;
                    const data = await httpGetJson(url, {}, 12);
                    const list = Array.isArray(data.list) ? data.list : [];
                    return list
                        .map(raw => normalizeVodItem(raw, src))
                        .filter(item => !isAdultItem(item) && item.media_type === mediaType);
                }

                const catLists = await Promise.all(targetIds.map(async (catId) => {
                    try {
                        const url = `${src.api}/api.php/provide/vod/?ac=videolist&pg=${page}&t=${catId}`;
                        const data = await httpGetJson(url, {}, 12);
                        const list = Array.isArray(data.list) ? data.list : [];
                        return list
                            .map(raw => normalizeVodItem(raw, src))
                            .filter(item => !isAdultItem(item) && item.media_type === mediaType);
                    } catch (_) {
                        return [];
                    }
                }));

                return catLists.flat();
            } catch (e) {
                console.warn(`[VantvData] fetchVodFeed failed for ${src.code}:`, e.message);
                return [];
            }
        }));

        // Deduplicate by title+media_type keeping the richest/freshest record
        const dedup = new Map();
        for (const list of results) {
            for (const item of list) {
                const key = `${item.media_type}:${item.title.toLowerCase()}`;
                const existing = dedup.get(key);
                if (!existing || (item.published_at > existing.published_at) || (!existing.description && item.description)) {
                    dedup.set(key, item);
                }
            }
        }
        return Array.from(dedup.values());
    }

    async function fetchVodMultiPage({ mediaType = 'all', pages = [1, 2], maxSources = 2 } = {}) {
        const chunks = await Promise.all(pages.map(pg => fetchVodFeed({ mediaType, page: pg, maxSources })));
        const dedup = new Map();
        for (const list of chunks) {
            for (const item of list) {
                const key = `${item.media_type}:${item.title.toLowerCase()}`;
                if (!dedup.has(key)) dedup.set(key, item);
            }
        }
        return Array.from(dedup.values());
    }

    async function fetchDoubanFeed({ tags = '', genres = '', countries = '', year_range = '', sort = 'T', range = '0,10', start = 0, mediaTypeHint = 'movie', countryHint = '', genreHint = '', platformHint = '' } = {}) {
        const withStatus = (arr, status, errorCode = '', errorMsg = '') => {
            arr.doubanStatus = status;
            arr.doubanError = errorCode;
            arr.doubanErrorMsg = errorMsg;
            return arr;
        };
        if (localStorage.getItem('doubanEnabled') === 'false') {
            return withStatus([], 'disabled', 'disabled', '豆瓣推薦輔助目前已關閉，請先於設定頁開啟。');
        }
        if (typeof fetchNewDoubanSearch !== 'function') {
            return withStatus([], 'error', 'unavailable', '豆瓣資料模組尚未就緒，請稍後重試。');
        }
        try {
            const data = await fetchNewDoubanSearch({
                tags,
                genres,
                countries,
                year_range,
                sort,
                range: range || '0,10',
                start: String(start || 0)
            });
            if (data && data.error) {
                return withStatus(
                    [],
                    'error',
                    data.error.code || 'error',
                    data.error.msg || '豆瓣資料讀取失敗，請稍後重試。'
                );
            }
            const subjects = (data && Array.isArray(data.subjects)) ? data.subjects : [];
            const items = subjects.map(s => normalizeDoubanItem(s, mediaTypeHint, countryHint, genreHint, year_range, platformHint));
            return withStatus(items, 'ok');
        } catch (err) {
            return withStatus([], 'error', 'exception', (err && err.message) ? err.message : '豆瓣資料讀取失敗，請稍後重試。');
        }
    }

    function toSimp(str) {
        const s = String(str || '');
        if (typeof window !== 'undefined' && typeof window.vantvToSimplified === 'function') {
            return window.vantvToSimplified(s);
        }
        return s;
    }

    // 解說／預告：只認括號標記與分類名稱，避免誤殺片名本身含這些字的正片
    function isExtraItem(item) {
        const title = toSimp(item.title || '');
        return /[\[【(（]\s*(电影解说|影视解说|解说|预告片|预告)\s*[\]】)）]/.test(title)
            || /解说|预告/.test(toSimp(item.type_name || ''));
    }

    function matchesKeyword(item, query) {
        const compact = s => toSimp(s || '').toLowerCase().replace(/\s+/g, '');
        return compact(item.title).includes(compact(query)) || matchesQueryAcrossFields(item, query);
    }

    function getKeywordSourceCodes() {
        return getActiveVodSources()
            .filter(src => !(typeof API_SITES !== 'undefined' && API_SITES[src.code] && API_SITES[src.code].keywordSearch === false))
            .map(src => src.code);
    }

    function expandQuery(query) {
        return window.VantvSearchExtras ? window.VantvSearchExtras.expandQuery(query) : [toSimp(String(query || '').trim())];
    }

    // exhausted 記錄「片源|關鍵字」：本次搜尋中不必再翻頁的組合
    function isKeywordSearchDone(query, exhausted) {
        const terms = expandQuery(query);
        return getKeywordSourceCodes().every(code => terms.every(t => exhausted.has(`${code}|${t}`)));
    }

    async function searchAllVodSources(query, page = 1, exhausted = new Set(), onPartial = null) {
        const terms = expandQuery(query);
        if (!terms.length || !terms[0]) return [];
        const codes = getKeywordSourceCodes();
        const sources = getActiveVodSources().filter(src => codes.includes(src.code));
        let done = 0;

        const perSource = await Promise.all(sources.map(async (src) => {
            const lists = await Promise.all(terms.map(async (term) => {
                const key = `${src.code}|${term}`;
                if (exhausted.has(key)) return [];
                try {
                    const url = `${src.api}/api.php/provide/vod/?ac=videolist&pg=${page}&wd=${encodeURIComponent(term)}`;
                    const data = await httpGetJson(url, {}, 10);
                    const list = Array.isArray(data.list) ? data.list : [];
                    // 整頁沒有任何符合（忽略 wd= 或模糊湊數）就停止向該站翻頁
                    const matched = list
                        .map(raw => normalizeVodItem(raw, src))
                        .filter(item => matchesKeyword(item, term));
                    if (matched.length === 0 || page >= Number(data.pagecount || 1)) exhausted.add(key);
                    return matched.filter(item => !isAdultItem(item));
                } catch (e) {
                    console.warn(`[VantvData] search failed for ${src.code}:`, e.message);
                    return [];
                }
            }));
            const items = lists.flat();
            done += 1;
            if (onPartial) onPartial(items, done, sources.length);
            return items;
        }));

        return perSource.flat();
    }

    function matchesCountry(item, countrySlug) {
        if (!countrySlug || countrySlug === 'all') return true;
        const countryCfg = COUNTRIES.find(c => c.slug === countrySlug);
        if (!countryCfg) return true;
        const hay = `${item.country || ''} ${item.country_raw || ''} ${item.type_name || ''}`.toLowerCase();
        if (countrySlug === 'other') {
            const known = COUNTRIES.filter(c => c.slug !== 'other');
            const matchesKnown = known.some(c => c.apiKeywords.some(k => hay.includes(k.toLowerCase())) || item.country === c.name);
            return !matchesKnown && hay.trim().length > 0;
        }
        return item.country === countryCfg.name || countryCfg.apiKeywords.some(k => hay.includes(k.toLowerCase()));
    }

    function matchesYear(item, yearVal) {
        if (!yearVal) return true;
        const y = item.release_year || parseYear(item.release_date);
        if (!y) {
            if (item.year_range_hint) {
                const yCfg = YEAR_OPTIONS.find(opt => opt.value === yearVal);
                if (yCfg && yCfg.range && item.year_range_hint === yCfg.range) return true;
            }
            return false;
        }
        if (yearVal === '2010s') return y >= 2010 && y <= 2019;
        if (yearVal === '2000s') return y >= 2000 && y <= 2009;
        if (yearVal === 'older') return y < 2000;
        return String(y) === String(yearVal);
    }

    function matchesGenre(item, genreLabel) {
        if (!genreLabel) return true;
        const cfg = GENRE_LIST.find(g => g.label === genreLabel);
        const hay = `${item.genres_raw || ''} ${(item.genres || []).join(',')} ${item.type_name || ''}`;
        if (!cfg) return hay.includes(genreLabel);
        return cfg.match.some(m => hay.includes(m));
    }

    function matchesQueryAcrossFields(item, query) {
        const q = toSimp(String(query || '').trim()).toLowerCase();
        if (!q) return true;
        const tokens = q.split(/\s+/).filter(Boolean);
        const haystack = toSimp([
            item.title,
            item.original_title,
            item.aliases,
            item.country,
            item.country_raw,
            item.genres_raw,
            (item.genres || []).join(' '),
            (item.actors || []).join(' '),
            (item.directors || []).join(' '),
            item.release_year ? String(item.release_year) : '',
            item.release_date,
            item.type_name
        ].join(' ')).toLowerCase();
        return tokens.every(t => haystack.includes(t));
    }

    function sortMediaItems(items, sortKey = 'published_at') {
        const list = [...items];
        const freqMap = new Map();
        for (const it of list) {
            const k = (it.title || '').toLowerCase();
            freqMap.set(k, (freqMap.get(k) || 0) + 1);
        }

        list.sort((a, b) => {
            switch (sortKey) {
                case 'published_at': {
                    const diff = (b.published_at || 0) - (a.published_at || 0);
                    if (diff !== 0) return diff;
                    return (b.updated_at || 0) - (a.updated_at || 0);
                }
                case 'latest_episode_at':
                case 'updated_at': {
                    const diff = (b.latest_episode_at || b.updated_at || 0) - (a.latest_episode_at || a.updated_at || 0);
                    if (diff !== 0) return diff;
                    return (b.published_at || 0) - (a.published_at || 0);
                }
                case 'release_date': {
                    const diff = (b.release_date_ms || 0) - (a.release_date_ms || 0);
                    if (diff !== 0) return diff;
                    return (b.release_year || 0) - (a.release_year || 0);
                }
                case 'rating': {
                    const diff = (b.rating || -1) - (a.rating || -1);
                    if (diff !== 0) return diff;
                    return (b.published_at || 0) - (a.published_at || 0);
                }
                case 'view_count': {
                    const diff = (b.view_count || 0) - (a.view_count || 0);
                    if (diff !== 0) return diff;
                    const freqDiff = (freqMap.get((b.title || '').toLowerCase()) || 0) - (freqMap.get((a.title || '').toLowerCase()) || 0);
                    if (freqDiff !== 0) return freqDiff;
                    return (b.rating || 0) - (a.rating || 0);
                }
                case 'title': {
                    return String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hant');
                }
                default:
                    return (b.published_at || 0) - (a.published_at || 0);
            }
        });
        return list;
    }

    function formatShortDate(ms) {
        if (!ms || ms <= 0) return '';
        const d = new Date(ms);
        if (Number.isNaN(d.getTime())) return '';
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        return `${mm}-${dd}`;
    }

    // --- My List Store (localStorage) ---
    function loadMyList() {
        try {
            const raw = localStorage.getItem(MY_LIST_STORAGE_KEY);
            const arr = raw ? JSON.parse(raw) : [];
            return Array.isArray(arr) ? arr : [];
        } catch (e) {
            return [];
        }
    }

    function saveMyList(list) {
        try {
            localStorage.setItem(MY_LIST_STORAGE_KEY, JSON.stringify(list));
        } catch (e) {
            console.error('[MyList] Save failed:', e);
        }
    }

    function isInMyList(item) {
        if (!item) return false;
        const list = loadMyList();
        return list.some(x => x.id === item.id || (x.title === item.title && x.media_type === item.media_type));
    }

    function toggleMyList(item) {
        if (!item || !item.title) return false;
        const list = loadMyList();
        const idx = list.findIndex(x => x.id === item.id || (x.title === item.title && x.media_type === item.media_type));
        if (idx >= 0) {
            list.splice(idx, 1);
            saveMyList(list);
            return false;
        }
        list.unshift({
            id: item.id,
            vod_id: item.vod_id || '',
            title: item.title,
            poster_url: item.poster_url || 'image/nomedia.png',
            media_type: item.media_type || 'movie',
            release_year: item.release_year || 0,
            rating: item.rating || null,
            latest_episode_label: item.latest_episode_label || '',
            source_code: item.source_code || '',
            source_name: item.source_name || '',
            provider: item.provider || 'vod',
            saved_at: Date.now()
        });
        saveMyList(list.slice(0, 200));
        return true;
    }

    window.VantvData = {
        COUNTRIES,
        GENRE_LIST,
        YEAR_OPTIONS,
        SERIES_PLATFORMS,
        RANKING_TYPES,
        RANKING_REGIONS,
        MY_LIST_STORAGE_KEY,
        clearAllCaches,
        httpGetJson,
        getActiveVodSources,
        fetchVodFeed,
        fetchVodMultiPage,
        fetchShortDramaFeed,
        fetchDoubanFeed,
        searchAllVodSources,
        isExtraItem,
        expandQuery,
        isKeywordSearchDone,
        detectAnimeSubType,
        matchesCountry,
        matchesYear,
        matchesGenre,
        matchesQueryAcrossFields,
        toSimplified: toSimp,
        sortMediaItems,
        formatShortDate,
        loadMyList,
        isInMyList,
        toggleMyList,
        normalizeVodItem,
        normalizeDoubanItem
    };
})();
