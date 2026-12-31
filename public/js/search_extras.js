// 搜尋輔助：台灣譯名對照、同片合併
(function () {
    const simp = s => (window.vantvToSimplified ? window.vantvToSimplified(String(s || '')) : String(s || ''));

    // [台灣譯名, 片源常用譯名]，可直接增列
    const TW_CN_TITLES = [
        ['神鬼奇航', '加勒比海盗'], ['玩命關頭', '速度与激情'], ['駭客任務', '黑客帝国'],
        ['寄生上流', '寄生虫'], ['全面啟動', '盗梦空间'], ['刺激1995', '肖申克的救赎'],
        ['魔戒', '指环王'], ['鏈鋸人', '电锯人'], ['捍衛戰士', '壮志凌云'],
        ['星際效應', '星际穿越'], ['腦筋急轉彎', '头脑特工队'], ['天外奇蹟', '飞屋环游记'],
        ['動物方城市', '疯狂动物城'], ['神隱少女', '千与千寻'], ['不可能的任務', '碟中谍'],
        ['終極警探', '虎胆龙威'], ['鐵達尼號', '泰坦尼克号'], ['魔鬼終結者', '终结者'],
        ['可可夜總會', '寻梦环游记']
    ];

    function expandQuery(query) {
        const q = simp(query).trim();
        const terms = q ? [q] : [];
        for (const [tw, cn] of TW_CN_TITLES) {
            const key = simp(tw);
            if (q.includes(key)) terms.push(q.replace(key, cn));
        }
        return Array.from(new Set(terms));
    }

    const titleKey = t => simp(t).toLowerCase().replace(/[\s·・:：\-—_，,。.!！?？'"“”‘’()（）\[\]【】《》]/g, '');
    const richness = it => (it.provider === 'vod' ? 8 : 0)
        + (String(it.poster_url || '').startsWith('http') ? 4 : 0)
        + (it.description ? 2 : 0) + (it.rating ? 1 : 0);

    // 同片名＋類型＋年份合併；缺年份者僅在只有一個年份時併入。維持傳入的排序
    function groupItems(list) {
        const years = new Map();
        const base = it => `${it.media_type}|${titleKey(it.title)}`;
        for (const it of list) {
            if (!years.has(base(it))) years.set(base(it), new Set());
            if (it.release_year) years.get(base(it)).add(it.release_year);
        }
        const groups = new Map();
        for (const it of list) {
            const set = years.get(base(it));
            const year = it.release_year || (set.size === 1 ? [...set][0] : 0);
            const key = `${base(it)}|${year}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(it);
        }
        return Array.from(groups.values()).map(items => {
            const primary = items.reduce((a, b) => (richness(b) > richness(a) ? b : a));
            const bySource = new Map();
            for (const it of items) {
                if (it.provider === 'vod' && !bySource.has(it.source_code)) bySource.set(it.source_code, it);
            }
            return { primary, sources: Array.from(bySource.values()) };
        });
    }

    window.VantvSearchExtras = { expandQuery, groupItems };
})();
