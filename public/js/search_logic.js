// 搜索功能 - 支持多选API、多页结果、按年份搜索/筛选，以及最新/热门排序

window.lastSearchAllResults = [];
window.lastSearchDoubanYearResults = [];
window.searchSortMode = 'latest'; // 'latest' | 'hot' | 'default'
window.searchSelectedYear = 'all';
window.lastSearchIsYearQuery = false;
window.lastSearchYearValue = '';

function extractNormalizedYear(val) {
    if (val === null || typeof val === 'undefined') return '';
    const match = String(val).match(/(19\d{2}|20\d{2})/);
    return match ? match[1] : '';
}

function parseVodTimestamp(timeStr) {
    if (!timeStr) return 0;
    const normalized = String(timeStr).trim().replace(' ', 'T');
    const ts = Date.parse(normalized);
    return Number.isFinite(ts) ? ts : 0;
}

function computeHotScore(item, titleFrequencyMap) {
    const normTitle = String(item.vod_name || '').trim().toLowerCase();
    const freq = titleFrequencyMap.get(normTitle) || 1;
    const hits = parseFloat(item.vod_hits || item.vod_hits_month || item.vod_hits_week || 0) || 0;
    const score = parseFloat(item.vod_douban_score || item.vod_score || item.rate || 0) || 0;
    return (freq * 1000) + Math.min(hits, 50000) * 0.05 + (score * 80);
}

function updateSearchSortButtonsUI() {
    const buttons = document.querySelectorAll('#searchFilterBar [data-search-sort]');
    buttons.forEach(btn => {
        const isActive = btn.getAttribute('data-search-sort') === window.searchSortMode;
        btn.className = isActive
            ? 'px-3 py-1 text-xs font-medium rounded-md bg-pink-600 text-white border border-pink-500 transition-colors'
            : 'px-3 py-1 text-xs font-medium rounded-md bg-[#222] text-gray-300 border border-[#333] hover:bg-[#333] transition-colors';
    });
}

function renderSearchYearFilterButtons(items) {
    const row = document.getElementById('searchYearFilterRow');
    const container = document.getElementById('searchYearButtons');
    if (!container) return;

    const yearSet = new Set();
    (items || []).forEach(item => {
        const y = extractNormalizedYear(item.vod_year);
        if (y) yearSet.add(y);
    });

    const years = Array.from(yearSet).sort((a, b) => parseInt(b, 10) - parseInt(a, 10));
    if (years.length === 0) {
        if (row) row.classList.add('hidden');
        container.innerHTML = '';
        return;
    }

    if (row) row.classList.remove('hidden');
    if (window.searchSelectedYear !== 'all' && !yearSet.has(window.searchSelectedYear)) {
        window.searchSelectedYear = 'all';
    }

    const allOptions = ['all', ...years];
    container.innerHTML = allOptions.map(yearVal => {
        const label = yearVal === 'all' ? '全部年份' : yearVal;
        const isActive = window.searchSelectedYear === yearVal;
        const cls = isActive
            ? 'px-2.5 py-1 text-xs font-medium rounded-md bg-cyan-600 text-white border border-cyan-400 transition-colors'
            : 'px-2.5 py-1 text-xs font-medium rounded-md bg-[#222] text-gray-300 border border-[#333] hover:bg-[#333] transition-colors';
        return `<button type="button" onclick="setSearchYearFilter('${yearVal}')" class="${cls}">${label}</button>`;
    }).join('');
}

async function setSearchSortMode(mode) {
    if (!['latest', 'hot', 'default'].includes(mode)) return;
    window.searchSortMode = mode;
    updateSearchSortButtonsUI();

    // If current search is a pure 4-digit year query and user switches between latest/hot, refresh Douban year results with matching sort
    if (window.lastSearchIsYearQuery && window.lastSearchYearValue && typeof fetchNewDoubanSearch === 'function') {
        const doubanSort = mode === 'hot' ? 'T' : 'R';
        try {
            if (typeof showLoading === 'function') showLoading();
            const yearStr = window.lastSearchYearValue;
            const doubanRes = await fetchNewDoubanSearch({
                year_range: `${yearStr},${yearStr}`,
                sort: doubanSort,
                range: '0,10',
                start: '0'
            });
            window.lastSearchDoubanYearResults = (doubanRes && Array.isArray(doubanRes.subjects)) ? doubanRes.subjects : [];
        } catch (e) {
            console.warn('[Search] Refreshing Douban year results failed:', e);
        } finally {
            if (typeof hideLoading === 'function') hideLoading();
        }
    }

    renderFilteredSearchResults();
}

function setSearchYearFilter(yearVal) {
    window.searchSelectedYear = yearVal || 'all';
    renderSearchYearFilterButtons(window.lastSearchAllResults);
    renderFilteredSearchResults();
}

function quickSearchByYear(yearStr) {
    const input = document.getElementById('searchInput');
    if (input) {
        input.value = String(yearStr);
    }
    search();
}

function renderFilteredSearchResults() {
    const resultsDiv = document.getElementById('results');
    const searchResultsCount = document.getElementById('searchResultsCount');
    if (!resultsDiv) return;

    updateSearchSortButtonsUI();

    const baseResults = Array.isArray(window.lastSearchAllResults) ? window.lastSearchAllResults : [];
    const doubanYearResults = Array.isArray(window.lastSearchDoubanYearResults) ? window.lastSearchDoubanYearResults : [];

    let filtered = baseResults;
    if (window.searchSelectedYear && window.searchSelectedYear !== 'all') {
        filtered = baseResults.filter(item => extractNormalizedYear(item.vod_year) === window.searchSelectedYear);
    }

    // Build frequency map for "hot" popularity ranking across multiple video sources
    const titleFreqMap = new Map();
    filtered.forEach(item => {
        const key = String(item.vod_name || '').trim().toLowerCase();
        if (key) titleFreqMap.set(key, (titleFreqMap.get(key) || 0) + 1);
    });

    const sorted = [...filtered];
    if (window.searchSortMode === 'latest') {
        sorted.sort((a, b) => {
            const yearDiff = (parseInt(extractNormalizedYear(b.vod_year), 10) || 0) - (parseInt(extractNormalizedYear(a.vod_year), 10) || 0);
            if (yearDiff !== 0) return yearDiff;
            const timeDiff = parseVodTimestamp(b.vod_time) - parseVodTimestamp(a.vod_time);
            if (timeDiff !== 0) return timeDiff;
            return computeHotScore(b, titleFreqMap) - computeHotScore(a, titleFreqMap);
        });
    } else if (window.searchSortMode === 'hot') {
        sorted.sort((a, b) => {
            const hotDiff = computeHotScore(b, titleFreqMap) - computeHotScore(a, titleFreqMap);
            if (hotDiff !== 0) return hotDiff;
            const yearDiff = (parseInt(extractNormalizedYear(b.vod_year), 10) || 0) - (parseInt(extractNormalizedYear(a.vod_year), 10) || 0);
            if (yearDiff !== 0) return yearDiff;
            return parseVodTimestamp(b.vod_time) - parseVodTimestamp(a.vod_time);
        });
    }

    const totalDisplayed = sorted.length + (window.lastSearchIsYearQuery ? doubanYearResults.length : 0);
    if (searchResultsCount) {
        searchResultsCount.textContent = totalDisplayed;
    }

    if (totalDisplayed === 0) {
        resultsDiv.innerHTML = `
            <div class="col-span-full text-center py-16">
                <svg class="mx-auto h-12 w-12 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" 
                          d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <h3 class="mt-2 text-lg font-medium text-gray-400">没有找到匹配的结果</h3>
                <p class="mt-1 text-sm text-gray-500">请尝试其他关键词、年份或更换数据源</p>
            </div>
        `;
        return;
    }

    let htmlParts = [];

    // Render Douban year recommendations first when the user searched directly by a 4-digit year
    if (window.lastSearchIsYearQuery && doubanYearResults.length > 0) {
        const sortLabel = window.searchSortMode === 'hot' ? '热门' : '最新';
        htmlParts.push(`
            <div class="col-span-full text-sm text-cyan-300 font-medium border-b border-[#2a2a32] pb-1.5">
                ${window.lastSearchYearValue} 年豆瓣${sortLabel}影视（点击卡片自动检索片源）
            </div>
        `);
        doubanYearResults.forEach(item => {
            const safeTitle = String(item.title || '').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            const safeTitleJs = String(item.title || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
            const safeRate = String(item.rate || '暂无').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            let coverUrl = item.cover || item.cover_url || 'image/nomedia.png';
            if (coverUrl && coverUrl.includes('doubanio.com')) {
                coverUrl = coverUrl.replace(/@.*?$/, '');
            }
            const safeCoverAttr = coverUrl.replace(/"/g, '&quot;');
            const directors = Array.isArray(item.directors) && item.directors.length > 0 ? item.directors.slice(0, 2).join(' / ') : '';
            const casts = Array.isArray(item.casts) && item.casts.length > 0 ? item.casts.slice(0, 3).join(' / ') : '';
            const subInfo = [directors ? `导演: ${directors}` : '', casts ? `主演: ${casts}` : ''].filter(Boolean).join(' · ') || '点击搜索可播放资源';
            const safeSubInfo = subInfo.replace(/</g, '&lt;').replace(/>/g, '&gt;');

            htmlParts.push(`
                <div class="card-hover bg-[#111] rounded-lg overflow-hidden cursor-pointer transition-all hover:scale-[1.02] h-full shadow-sm hover:shadow-md border border-[#222]" 
                     onclick="if(typeof fillAndSearchWithDouban === 'function') fillAndSearchWithDouban('${safeTitleJs}')">
                    <div class="flex h-full">
                        <div class="relative flex-shrink-0 search-card-img-container">
                            <img src="${safeCoverAttr}" data-original-src="${safeCoverAttr}" alt="${safeTitle}" 
                                 class="h-full w-full object-cover transition-transform hover:scale-110" 
                                 onerror="if(window.VanTVDownload){window.VanTVDownload.loadImageFallback(this, this.dataset.originalSrc);}else{this.onerror=null;this.src='image/nomedia.png';}" 
                                 loading="lazy" referrerpolicy="no-referrer-when-downgrade">
                            <div class="absolute bottom-1 left-1 bg-black/70 text-white text-xs px-1.5 py-0.5 rounded">
                                <span class="text-yellow-400">★</span> ${safeRate}
                            </div>
                        </div>
                        <div class="p-2 flex flex-col flex-grow">
                            <div class="flex-grow">
                                <h3 class="font-semibold mb-2 break-words line-clamp-2" title="${safeTitle}">${safeTitle}</h3>
                                <div class="flex flex-wrap gap-1 mb-2">
                                    <span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-purple-500 text-purple-300">${window.lastSearchYearValue}</span>
                                    <span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-pink-500 text-pink-300">${sortLabel}推荐</span>
                                </div>
                                <p class="text-gray-400 text-xs line-clamp-2 overflow-hidden mb-2">${safeSubInfo}</p>
                            </div>
                            <div class="flex justify-between items-center mt-1 pt-1 border-t border-gray-800">
                                <span class="bg-[#222] text-xs px-1.5 py-0.5 rounded-full text-cyan-300">豆瓣${window.lastSearchYearValue}</span>
                            </div>
                        </div>
                    </div>
                </div>
            `);
        });

        if (sorted.length > 0) {
            htmlParts.push(`
                <div class="col-span-full text-sm text-gray-300 font-medium border-b border-[#2a2a32] pb-1.5 mt-2">
                    片源直接匹配结果 (${sorted.length})
                </div>
            `);
        }
    }

    const safeResults = sorted.map(item => {
        const safeId = item.vod_id ? item.vod_id.toString().replace(/[^\w-]/g, '') : '';
        const safeName = (item.vod_name || '').toString()
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
        const safeNameJs = (item.vod_name || '').toString()
            .replace(/\\/g, '\\\\')
            .replace(/'/g, "\\'")
            .replace(/"/g, '&quot;');
        const sourceInfo = item.source_name ? 
            `<span class="bg-[#222] text-xs px-1.5 py-0.5 rounded-full">${item.source_name.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</span>` : '';
        const sourceCode = item.source_code || '';
        const apiUrlAttr = item.api_url ? 
            `data-api-url="${item.api_url.replace(/"/g, '&quot;')}"` : '';
        const hasCover = item.vod_pic && item.vod_pic.startsWith('http');
        const safePicAttr = hasCover ? item.vod_pic.replace(/"/g, '&quot;') : 'image/nomedia.png';
        const vodDateStr = item.vod_time ? String(item.vod_time).split(' ')[0] : '';
        const normYear = extractNormalizedYear(item.vod_year);

        return `
            <div class="card-hover bg-[#111] rounded-lg overflow-hidden cursor-pointer transition-all hover:scale-[1.02] h-full shadow-sm hover:shadow-md" 
                 onclick="if(typeof showDetails === 'function') showDetails('${safeId}','${safeNameJs}','${sourceCode}'); else console.error('showDetails not defined')" ${apiUrlAttr}>
                <div class="flex h-full">
                    ${hasCover ? `
                    <div class="relative flex-shrink-0 search-card-img-container">
                        <img src="${safePicAttr}" data-original-src="${safePicAttr}" alt="${safeName}" 
                             class="h-full w-full object-cover transition-transform hover:scale-110" 
                             onerror="if(window.VanTVDownload){window.VanTVDownload.loadImageFallback(this, this.dataset.originalSrc);}else{this.onerror=null;this.src='image/nomedia.png';}" 
                             loading="lazy" referrerpolicy="no-referrer-when-downgrade">
                        <div class="absolute inset-0 bg-gradient-to-r from-black/30 to-transparent"></div>
                    </div>` : ''}
                    
                    <div class="p-2 flex flex-col flex-grow">
                        <div class="flex-grow">
                            <h3 class="font-semibold mb-2 break-words line-clamp-2 ${hasCover ? '' : 'text-center'}" title="${safeName}">${safeName}</h3>
                            
                            <div class="flex flex-wrap ${hasCover ? '' : 'justify-center'} gap-1 mb-2">
                                ${(item.type_name || '').toString() ? 
                                  `<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-blue-500 text-blue-300">
                                      ${(item.type_name || '').toString().replace(/</g, '&lt;')}
                                  </span>` : ''}
                                ${normYear ? 
                                  `<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-purple-500 text-purple-300">
                                      ${normYear}
                                  </span>` : ''}
                                ${vodDateStr ? 
                                  `<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-emerald-500 text-emerald-300">
                                      ${vodDateStr}
                                  </span>` : ''}
                            </div>
                            <p class="text-gray-400 line-clamp-2 overflow-hidden ${hasCover ? '' : 'text-center'} mb-2">
                                ${(item.vod_remarks || '暂无介绍').toString().replace(/</g, '&lt;')}
                            </p>
                        </div>
                        
                        <div class="flex justify-between items-center mt-1 pt-1 border-t border-gray-800">
                            ${sourceInfo ? `<div>${sourceInfo}</div>` : '<div></div>'}
                        </div>
                    </div>
                </div>
            </div>
        `;
    });

    htmlParts = htmlParts.concat(safeResults);
    resultsDiv.innerHTML = htmlParts.join('');
}

async function search() {
    // 密码保护校验
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            if (typeof showPasswordModal === 'function') showPasswordModal(); else console.error("showPasswordModal not defined");
            return;
        }
    }
    const query = document.getElementById('searchInput').value.trim();
    
    if (!query) {
        if (typeof showToast === 'function') showToast('请输入搜索内容或年份', 'info'); else console.warn('showToast not defined');
        return;
    }
    
    if (selectedAPIs.length === 0) {
        if (typeof showToast === 'function') showToast('请至少选择一个API源', 'warning'); else console.warn('showToast not defined');
        return;
    }
    
    if (typeof showLoading === 'function') showLoading(); else console.log("Loading...");
    
    try {
        if (typeof saveSearchHistory === 'function') saveSearchHistory(query);
        sessionStorage.setItem('lastSearchQuery', query);
        sessionStorage.setItem('lastPageView', 'searchResults');

        const isPureYear = /^(19\d{2}|20\d{2})$/.test(query);
        window.lastSearchIsYearQuery = isPureYear;
        window.lastSearchYearValue = isPureYear ? query : '';
        window.searchSelectedYear = 'all';
        window.lastSearchAllResults = [];
        window.lastSearchDoubanYearResults = [];

        const resultsAreaEl = document.getElementById('resultsArea');
        if (resultsAreaEl) resultsAreaEl.classList.remove('hidden');

        // Start Douban year query in parallel when the user searches a 4-digit year
        let doubanYearPromise = Promise.resolve([]);
        if (isPureYear && typeof fetchNewDoubanSearch === 'function') {
            const doubanSort = window.searchSortMode === 'hot' ? 'T' : 'R';
            doubanYearPromise = fetchNewDoubanSearch({
                year_range: `${query},${query}`,
                sort: doubanSort,
                range: '0,10',
                start: '0'
            }).then(res => (res && Array.isArray(res.subjects)) ? res.subjects : [])
              .catch(err => {
                  console.warn('[Search] Douban year query failed:', err);
                  return [];
              });
        }

        let allResults = [];
        const searchPromises = selectedAPIs.map(async (apiId) => {
            let apiUrl = ''; 
            try {
                let apiName, apiBaseUrl;
                
                if (apiId.startsWith('custom_')) {
                    const customIndex = apiId.replace('custom_', '');
                    const customApi = (typeof getCustomApiInfo === 'function') ? getCustomApiInfo(customIndex) : null; 
                    if (!customApi) return [];
                    apiBaseUrl = customApi.url;
                    apiUrl = apiBaseUrl + API_CONFIG.search.path + encodeURIComponent(query);
                    apiName = customApi.name;
                } else {
                    if (!API_SITES[apiId]) return [];
                    apiBaseUrl = API_SITES[apiId].api;
                    apiUrl = apiBaseUrl + API_CONFIG.search.path + encodeURIComponent(query);
                    apiName = API_SITES[apiId].name;
                }
                
                if (!tauriConstants || !tauriConstants.invoke) {
                    console.error(`[MY_APP_DEBUG_APP_SEARCH] API ${apiId} Tauri invoke function is not available.`);
                    return [];
                }
                const rustRequestOptions = {
                    url: apiUrl,
                    method: "GET",
                    headers: API_CONFIG.search.headers,
                    timeout_secs: Math.floor(AGGREGATED_SEARCH_CONFIG.timeout / 1000) || 8
                };
                
                const rustResponse = await tauriConstants.invoke('make_http_request', { options: rustRequestOptions });

                if (!(rustResponse.status >= 200 && rustResponse.status < 300)) {
                    return [];
                }
                
                let data;
                try {
                    data = JSON.parse(rustResponse.body);
                } catch (parseError) {
                    return [];
                }
                
                if (!data || !data.list || !Array.isArray(data.list)) { 
                    return [];
                }
                
                const results = data.list.map(item => ({
                    ...item,
                    source_name: apiName,
                    source_code: apiId,
                    api_url: apiId.startsWith('custom_') ? (typeof getCustomApiInfo === 'function' ? getCustomApiInfo(apiId.replace('custom_', ''))?.url : undefined) : undefined
                }));
                
                const pageCount = data.pagecount || 1;
                const pagesToFetch = Math.min(pageCount - 1, API_CONFIG.search.maxPages - 1);
                
                if (pagesToFetch > 0) {
                    const additionalPagePromises = [];
                    for (let page = 2; page <= pagesToFetch + 1; page++) {
                        const pageUrl = apiBaseUrl + API_CONFIG.search.pagePath
                            .replace('{query}', encodeURIComponent(query))
                            .replace('{page}', page);
                        
                        const pagePromise = (async () => {
                            try {
                                if (!tauriConstants || !tauriConstants.invoke) return [];
                                const pageRequestOptions = {
                                    url: pageUrl,
                                    method: "GET",
                                    headers: API_CONFIG.search.headers,
                                    timeout_secs: Math.floor(AGGREGATED_SEARCH_CONFIG.timeout / 1000) || 8
                                };
                                const pageRustResponse = await tauriConstants.invoke('make_http_request', { options: pageRequestOptions });
                                if (!(pageRustResponse.status >= 200 && pageRustResponse.status < 300)) return [];
                                const pageData = JSON.parse(pageRustResponse.body);
                                if (!pageData || !pageData.list || !Array.isArray(pageData.list)) return [];
                                return pageData.list.map(item => ({
                                    ...item,
                                    source_name: apiName,
                                    source_code: apiId,
                                    api_url: apiId.startsWith('custom_') ? (typeof getCustomApiInfo === 'function' ? getCustomApiInfo(apiId.replace('custom_', ''))?.url : undefined) : undefined
                                }));
                            } catch (error) { 
                                return [];
                            }
                        })();
                        additionalPagePromises.push(pagePromise);
                    }
                    const additionalResults = await Promise.all(additionalPagePromises);
                    additionalResults.forEach(pageResults => {
                        if (pageResults.length > 0) {
                            results.push(...pageResults);
                        }
                    });
                }
                return results;
            } catch (error) { 
                console.warn(`API ${apiId} (${apiUrl || 'URL未定义'}) 搜索失败:`, error.message);
                return [];
            }
        });
        
        const [resultsArray, doubanYearItems] = await Promise.all([
            Promise.all(searchPromises),
            doubanYearPromise
        ]);
        
        resultsArray.forEach(results => {
            if (Array.isArray(results) && results.length > 0) {
                allResults = allResults.concat(results);
            }
        });

        const yellowFilterEnabled = localStorage.getItem('yellowFilterEnabled') === 'true';
        if (yellowFilterEnabled) {
            const banned = ['伦理片','福利','里番动漫','门事件','萝莉少女','制服诱惑','国产传媒','cosplay','黑丝诱惑','无码','日本无码','有码','日本有码','SWAG','网红主播', '色情片','同性片','福利视频','福利片'];
            allResults = allResults.filter(item => {
                const typeName = item.type_name || '';
                return !banned.some(keyword => typeName.includes(keyword));
            });
        }

        window.lastSearchAllResults = allResults;
        window.lastSearchDoubanYearResults = doubanYearItems || [];

        renderSearchYearFilterButtons(allResults);
        renderFilteredSearchResults();
    } catch (error) {
        console.error('搜索错误:', error);
        if (error.name === 'AbortError') {
            if (typeof showToast === 'function') showToast('搜索请求超时，请检查网络连接', 'error');
        } else {
            if (typeof showToast === 'function') showToast('搜索请求失败，请稍后重试', 'error');
        }
    } finally {
        if (typeof hideLoading === 'function') hideLoading();
    }
}
