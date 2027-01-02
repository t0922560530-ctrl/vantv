// 显示详情 - 修改为支持自定义API
async function showDetails(id, vod_name, sourceCode) {
    // 密码保护校验
    if (window.isPasswordProtected && window.isPasswordVerified) { // Assuming these are globally available
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            if (typeof showPasswordModal === 'function') showPasswordModal(); else console.error("showPasswordModal not defined");
            return;
        }
    }
    if (!id) {
        if (typeof showToast === 'function') showToast('视频ID无效', 'error'); else console.warn('showToast not defined');
        return;
    }
    
    if (typeof showLoading === 'function') showLoading(); else console.log("Loading details..."); // Assuming showLoading is global

    try {
        let apiParams = ''; // Not used with current direct URL construction
        
        let detailApiUrl;
        // API_CONFIG and API_SITES assumed to be global
        if (sourceCode.startsWith('custom_')) {
            const customIndex = sourceCode.replace('custom_', '');
            // getCustomApiInfo from api_management.js
            const customApi = (typeof getCustomApiInfo === 'function') ? getCustomApiInfo(customIndex) : null;
            if (!customApi) throw new Error('Custom API not found for detail request');
            const baseDetailUrl = customApi.detail || customApi.url; 
            detailApiUrl = baseDetailUrl + API_CONFIG.detail.path + encodeURIComponent(id);
        } else {
            const apiSite = API_SITES[sourceCode];
            if (!apiSite) throw new Error('API site config not found for detail request');
            const baseDetailUrl = apiSite.detail || apiSite.api; 
            detailApiUrl = baseDetailUrl + API_CONFIG.detail.path + encodeURIComponent(id);
        }

        let rawBody = '';
        if (typeof tauriConstants !== 'undefined' && tauriConstants.invoke) {
            const requestOptions = {
                url: detailApiUrl,
                method: "GET",
                headers: API_CONFIG.detail.headers,
                timeout_secs: 15 
            };
            console.log(`[MY_APP_DEBUG_APP_DETAIL] Invoking make_http_request for details:`, JSON.stringify(requestOptions));

            const rustResponse = await tauriConstants.invoke('make_http_request', { options: requestOptions });
            console.log(`[MY_APP_DEBUG_APP_DETAIL] Detail Response from Rust. Status: ${rustResponse.status}. Body preview: ${(rustResponse.body || "").substring(0,100)}`);

            if (!(rustResponse.status >= 200 && rustResponse.status < 300)) {
                throw new Error(`Failed to fetch details (via Rust). Status: ${rustResponse.status}, Body: ${rustResponse.body}`);
            }
            rawBody = rustResponse.body || '';
        } else {
            // Web / iOS Safari PWA fallback via /proxy/
            const targetUrl = (typeof window !== 'undefined' && window.location.protocol.startsWith('http') && !detailApiUrl.startsWith('/'))
                ? `/proxy/${encodeURIComponent(detailApiUrl)}`
                : detailApiUrl;
            const resp = await fetch(targetUrl);
            if (!resp.ok) {
                throw new Error(`Failed to fetch details (via Web). Status: ${resp.status}`);
            }
            rawBody = await resp.text();
        }
        
        const data = JSON.parse(rawBody);
        
        const modal = document.getElementById('modal');
        const modalTitleEl = document.getElementById('modalTitle'); // Renamed to avoid conflict
        const modalContent = document.getElementById('modalContent');
        
        const videoData = data.list && data.list.length > 0 ? data.list[0] : null;

        let sourceNameDisplay = '';
        if (videoData && videoData.source_name) {
            sourceNameDisplay = videoData.source_name;
        } else if (sourceCode) {
            if (sourceCode.startsWith('custom_')) {
                const customIndex = sourceCode.replace('custom_', '');
                const customApi = (typeof getCustomApiInfo === 'function') ? getCustomApiInfo(customIndex) : null;
                if (customApi) sourceNameDisplay = customApi.name;
            } else if (API_SITES[sourceCode]) {
                sourceNameDisplay = API_SITES[sourceCode].name;
            }
        }
        const sourceNameSpan = sourceNameDisplay ? ` <span class="text-sm font-normal text-gray-400">(${(sourceNameDisplay || '').replace(/</g, '&lt;').replace(/>/g, '&gt;')})</span>` : '';
        
        const safeVodName = (vod_name || (videoData ? videoData.vod_name : '未知影片')).replace(/</g, '&lt;').replace(/>/g, '&gt;');
        modalTitleEl.innerHTML = `<span class="break-words">${safeVodName}</span>${sourceNameSpan}`;
        
        // currentVideoTitle from app_globals.js
        currentVideoTitle = vod_name || (videoData ? videoData.vod_name : '未知影片');
        window._detailsVideoPoster = (videoData && videoData.vod_pic)
            || (window._vantvCurrentDetailItem && window._vantvCurrentDetailItem.poster_url)
            || '';
        
        const episodesRaw = videoData ? videoData.vod_play_url : null;
        const playFromRaw = videoData ? videoData.vod_play_from : '';
        const groupLabels = (playFromRaw && typeof playFromRaw === 'string') ? playFromRaw.split('$$$') : [];
        const playableGroups = [];

        if (episodesRaw && typeof episodesRaw === 'string') {
            const rawGroups = episodesRaw.split('$$$');
            rawGroups.forEach((groupStr, idx) => {
                if (!groupStr) return;
                const eps = groupStr.split('#').map(singleEpisodeStr => {
                    const parts = singleEpisodeStr.split('$');
                    const epUrl = (parts.length > 1 ? parts[1] : parts[0] || '').trim();
                    const epName = (parts.length > 1 ? parts[0] : `第${idx + 1}集`).trim();
                    if (epUrl && (epUrl.startsWith('http://') || epUrl.startsWith('https://') || epUrl.includes('.m3u8'))) {
                        return { name: epName || '正片', url: epUrl.replace(/"/g, '') };
                    }
                    return null;
                }).filter(ep => ep && ep.url);

                if (eps.length > 0) {
                    const directCount = eps.filter(ep => /\.(m3u8|mp4|mkv|webm|ts)(\?|$)/i.test(ep.url) || ep.url.includes('m3u8')).length;
                    const label = (groupLabels[idx] || `線路 ${playableGroups.length + 1}`).trim();
                    playableGroups.push({
                        label,
                        episodes: eps,
                        isDirect: directCount > 0,
                        score: (directCount > 0 ? 1000 : 0) + (/m3u8/i.test(label) ? 100 : 0) + eps.length
                    });
                }
            });
        }

        // Prefer direct playable (.m3u8/.mp4) groups first
        playableGroups.sort((a, b) => b.score - a.score);
        const parsedEpisodes = playableGroups.length > 0 ? playableGroups[0].episodes : [];

        if (parsedEpisodes.length > 0) {
            window._detailsPlayGroups = playableGroups;
            window._detailsActiveGroupIdx = 0;
            currentEpisodes = parsedEpisodes.map(ep => ep.url); // currentEpisodes from app_globals.js
            episodesReversed = false; // episodesReversed from app_globals.js
            window._detailsDownloadMode = false;
            window._detailsParsedEpisodes = parsedEpisodes;

            const safeSourceCode = String(sourceCode || '').replace(/'/g, "\\'");
            const groupTabsHtml = playableGroups.length > 1 ? `
                <div id="detailsPlayGroupTabs" class="flex flex-wrap items-center gap-1.5 mb-3">
                    <span class="text-xs text-slate-400 mr-1">播放線路：</span>
                    ${playableGroups.map((g, gi) => `
                        <button type="button" data-group-idx="${gi}" onclick="selectDetailsPlayGroup(${gi}, '${safeSourceCode}')"
                                class="px-2.5 py-1 text-xs rounded-lg border transition ${gi === 0 ? 'bg-blue-600 border-blue-400 text-white font-semibold' : 'bg-[#0d1526] border-slate-700 text-slate-300 hover:border-sky-400'}">
                            ${(g.label || `線路 ${gi + 1}`).replace(/</g, '&lt;')} (${g.episodes.length}集)
                        </button>
                    `).join('')}
                </div>
            ` : '';

            modalContent.innerHTML = `
                ${groupTabsHtml}
                <div class="flex flex-wrap justify-end items-center gap-2 mb-3">
                    <span id="downloadModeHint" class="hidden text-xs text-sky-400 mr-auto">點選下方集數即可加入背景下載（可連點多集）</span>
                    <button id="detailsDownloadModeBtn" onclick="toggleDetailsDownloadMode('${safeSourceCode}')" class="px-3 py-1 bg-[#0d1526] hover:bg-[#13203b] border border-slate-700 text-white rounded-lg transition-colors flex items-center space-x-1 text-sm">
                        <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5m0 0l5-5m-5 5V4" />
                        </svg>
                        <span>下載劇集</span>
                    </button>
                    <button onclick="toggleEpisodeOrder('${safeSourceCode}')" class="px-3 py-1 bg-[#0d1526] hover:bg-[#13203b] border border-slate-700 rounded-lg transition-colors flex items-center space-x-1 text-sm">
                        <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                            <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-11a1 1 0 10-2 0v3.586L7.707 9.293a1 1 0 00-1.414 1.414l3 3a1 1 0 001.414 0l3-3a1 1 0 00-1.414-1.414L11 10.586V7z" clip-rule="evenodd" />
                        </svg>
                        <span>倒序排列</span>
                    </button>
                    <button title="批次複製播放連結" onclick="copyLinks()" class="px-2 py-1 bg-[#0d1526] hover:bg-[#13203b] border border-slate-700 text-white rounded-lg transition">
                        <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
                        </svg>
                    </button>
                </div>
                <div id="episodesGrid" class="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2">
                    ${renderEpisodes(currentVideoTitle, sourceCode, parsedEpisodes)}
                </div>
            `;
        } else {
            modalContent.innerHTML = '<p class="text-center text-slate-400 py-8">此片源目前沒有可播放的影片線路，請嘗試切換其他片源</p>';
        }
        
        if (modal) modal.classList.remove('hidden');
        return true;
    } catch (error) {
        console.error('獲取詳情錯誤:', error);
        let errorMsg = '取得影片詳情失敗，請稍後再試';
        if (error && error.message && error.message.toLowerCase().includes('json')) {
            errorMsg = '取得詳情失敗：回傳資料格式異常';
        } else if (error && error.message) {
            errorMsg = `取得詳情失敗：${error.message}`;
        }
        if (typeof showToast === 'function') showToast(errorMsg, 'error'); else console.error(errorMsg);
    } finally {
        if (typeof hideLoading === 'function') hideLoading(); else console.log("Details loading complete.");
    }
}

function selectDetailsPlayGroup(groupIdx, sourceCode) {
    const groups = window._detailsPlayGroups;
    if (!Array.isArray(groups) || !groups[groupIdx]) return;
    window._detailsActiveGroupIdx = groupIdx;
    const selected = groups[groupIdx].episodes;
    window._detailsParsedEpisodes = selected;
    currentEpisodes = selected.map(ep => ep.url);

    const tabs = document.querySelectorAll('#detailsPlayGroupTabs [data-group-idx]');
    tabs.forEach(btn => {
        const idx = parseInt(btn.getAttribute('data-group-idx'), 10);
        if (idx === groupIdx) {
            btn.className = 'px-2.5 py-1 text-xs rounded-lg border transition bg-blue-600 border-blue-400 text-white font-semibold';
        } else {
            btn.className = 'px-2.5 py-1 text-xs rounded-lg border transition bg-[#0d1526] border-slate-700 text-slate-300 hover:border-sky-400';
        }
    });

    const episodesGrid = document.getElementById('episodesGrid');
    if (episodesGrid) {
        episodesGrid.innerHTML = renderEpisodes(currentVideoTitle, sourceCode, selected);
    }
}

function handleEpisodeItemClick(episodeUrl, vodName, sourceCode, realIndex, episodeLabel) {
    if (window._detailsDownloadMode) {
        if (window.VanTVDownload && typeof window.VanTVDownload.downloadVideo === 'function') {
            const poster = window._detailsVideoPoster || '';
            window.VanTVDownload.downloadVideo(episodeUrl, vodName, episodeLabel, poster);
        } else if (typeof showToast === 'function') {
            showToast('下載模組尚未就緒', 'error');
        }
        return;
    }
    if (typeof playVideo === 'function') {
        playVideo(episodeUrl, vodName, sourceCode, realIndex);
    } else {
        console.error('playVideo not defined');
    }
}

function toggleDetailsDownloadMode(sourceCode) {
    window._detailsDownloadMode = !window._detailsDownloadMode;
    const btn = document.getElementById('detailsDownloadModeBtn');
    const hint = document.getElementById('downloadModeHint');
    if (btn) {
        if (window._detailsDownloadMode) {
            btn.classList.remove('bg-[#0d1526]', 'border-slate-700');
            btn.classList.add('bg-blue-600', 'border-sky-400');
            btn.querySelector('span').textContent = '退出下載模式';
        } else {
            btn.classList.remove('bg-blue-600', 'border-sky-400');
            btn.classList.add('bg-[#0d1526]', 'border-slate-700');
            btn.querySelector('span').textContent = '下載劇集';
        }
    }
    if (hint) {
        hint.classList.toggle('hidden', !window._detailsDownloadMode);
    }
    const episodesGrid = document.getElementById('episodesGrid');
    if (episodesGrid && window._detailsParsedEpisodes) {
        episodesGrid.innerHTML = renderEpisodes(currentVideoTitle, sourceCode, window._detailsParsedEpisodes);
    }
}

// 辅助函数用于渲染剧集按钮
function renderEpisodes(vodName, sourceCode, parsedEpisodesArray) {
    if (!parsedEpisodesArray || parsedEpisodesArray.length === 0) return '';

    // episodesReversed and currentEpisodes from app_globals.js
    const episodesToRender = episodesReversed ? [...parsedEpisodesArray].reverse() : [...parsedEpisodesArray];
    const isDlMode = !!window._detailsDownloadMode;
    
    return episodesToRender.map((episodeData, loopIndex) => {
        const originalUrl = episodeData.url;
        let realIndex = currentEpisodes.indexOf(originalUrl); 
        if (realIndex === -1) { 
            realIndex = episodesReversed ? (parsedEpisodesArray.length - 1 - loopIndex) : loopIndex;
        }

        const safeEpisodeUrl = (episodeData.url || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
        const safeVodName = (vodName || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
        
        const displayEpisodeText = `第${realIndex + 1}集`;
        const safeLabel = (episodeData.name || displayEpisodeText).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
        const tooltipText = (episodeData.name || displayEpisodeText).replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const btnStyle = isDlMode
            ? 'px-4 py-2 bg-[#162733] hover:bg-[#1e3a4d] border border-cyan-500/60 text-cyan-200 rounded-lg transition-colors text-center episode-btn truncate'
            : 'px-4 py-2 bg-[#222] hover:bg-[#333] border border-[#333] rounded-lg transition-colors text-center episode-btn truncate';
        
        return `
            <button id="episode-${realIndex}" onclick="handleEpisodeItemClick('${safeEpisodeUrl}','${safeVodName}', '${sourceCode}', ${realIndex}, '${safeLabel}')" 
                    class="${btnStyle}" title="${tooltipText}">
                ${isDlMode ? '⬇ ' : ''}${displayEpisodeText}
            </button>
        `;
    }).join('');
}

// 复制视频链接到剪贴板
function copyLinks() {
    // currentEpisodes and episodesReversed from app_globals.js
    const episodes = episodesReversed ? [...currentEpisodes].reverse() : currentEpisodes;
    const linkList = episodes.join('\r\n');
    if (window.VanTVDownload && typeof window.VanTVDownload.copyText === 'function') {
        window.VanTVDownload.copyText(linkList, '播放链接已复制');
        return;
    }
    navigator.clipboard.writeText(linkList).then(() => {
        if (typeof showToast === 'function') showToast('播放链接已复制', 'success'); else console.log('Links copied.');
    }).catch(err => {
        if (typeof showToast === 'function') showToast('复制失败，请检查浏览器权限', 'error'); else console.error('Copy failed:', err);
    });
}

// 切换排序状态的函数
function toggleEpisodeOrder(sourceCode) {
    episodesReversed = !episodesReversed; // episodesReversed from app_globals.js
    const episodesGrid = document.getElementById('episodesGrid');
    if (episodesGrid) {
        const tempParsedEpisodes = window._detailsParsedEpisodes || currentEpisodes.map((url, index) => ({ name: `第 ${index + 1} 集`, url: url }));
        episodesGrid.innerHTML = renderEpisodes(currentVideoTitle, sourceCode, tempParsedEpisodes);
    }
    
    const toggleBtn = document.querySelector(`button[onclick="toggleEpisodeOrder('${sourceCode}')"]`);
    if (toggleBtn) {
        toggleBtn.querySelector('span').textContent = episodesReversed ? '正序排列' : '倒序排列';
        const arrowIcon = toggleBtn.querySelector('svg');
        if (arrowIcon) {
            arrowIcon.style.transform = episodesReversed ? 'rotate(180deg)' : 'rotate(0deg)';
        }
    }
}
