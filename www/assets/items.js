(function () {
  'use strict';

  /* ================= helpers ================= */
  function el(id) { return document.getElementById(id); }
  function idxData() { return TFT.data['unit-items-index'] || {}; }
  function itemMeta(k) { return (idxData().item_meta || {})[k] || { cn: k, cat: 'other', icon: '' }; }
  function catLabel(cat) { return ({ standard: '常规', artifact: '神器', radiant: '光明', emblem: '转职', other: '其他' })[cat] || '其他'; }
  function catTag(cat) { return '<span class="cat-tag ' + TFT.esc(cat || 'other') + '">' + TFT.esc(catLabel(cat)) + '</span>'; }
  function fmtDelta(d) {
    if (d == null) return '—';
    return '<span class="' + (d < 0 ? 'delta-neg' : (d > 0 ? 'delta-pos' : '')) + '">' + TFT.signed(d, '', 2) + '</span>';
  }
  function itemImg(k, size) {
    const m = itemMeta(k);
    if (!m.icon) return '<span class="ph">?</span>';
    return '<img src="' + TFT.esc(m.icon) + '" alt="' + TFT.esc(m.cn) + '" width="' + size + '" height="' + size + '" loading="lazy" decoding="async" data-fb="?" data-fb-class="ph">';
  }
  function containsMultiset(ks, picked) {
    const need = {}; (picked || []).forEach((k) => { need[k] = (need[k] || 0) + 1; });
    const have = {}; (ks || []).forEach((k) => { have[k] = (have[k] || 0) + 1; });
    return Object.keys(need).every((k) => (have[k] || 0) >= need[k]);
  }
  function remainingItems(ks, picked) {
    const rest = (ks || []).slice();
    (picked || []).forEach((k) => { const i = rest.indexOf(k); if (i >= 0) rest.splice(i, 1); });
    return rest;
  }
  function unitCount(u) { return (u.tactics && u.tactics.count) || (u.opgg && u.opgg.count) || 0; }
  const hasItems = (d) => !!(d && Array.isArray(d.items) && d.items.length);
  function sortedUnits() {
    return (idxData().units || []).slice().sort((a, b) =>
      (b.cost - a.cost) || (unitCount(b) - unitCount(a)));
  }
  function findUnit(key) { return (idxData().units || []).filter((u) => u.key === key)[0] || null; }
  function imgTag(src, alt, size, fb, cls) {
    const clsAttr = cls ? ' class="' + TFT.esc(cls) + '"' : '';
    if (!src) return '<span class="ph">' + TFT.esc(fb || '?') + '</span>';
    return '<img' + clsAttr + ' src="' + TFT.esc(src) + '" alt="' + TFT.esc(alt || '') + '" width="' + size + '" height="' + size + '" loading="lazy" decoding="async" data-fb="' + TFT.esc(fb || '?') + '" data-fb-class="ph">';
  }

  /* ================= state & cache ================= */
  const SAMPLE_FILTERS = [0, 50, 100, 500];
  const state = {
    cost: 'all',
    q: '',
    unitKey: '',
    src: 'tactics',
    picked: [],
    itemCat: 'hot',
    itemQ: '',
    hideLow: false,
    builderSort: 'delta',
    builderSortDir: 'asc',
    builderMinSample: 0,
    tab: 'trios',
    tabSort: 'count',
    tabSortDir: 'desc',
    tabMinSample: 0
  };
  function defaultSortDir(col) {
    return (col === 'delta' || col === 'place') ? 'asc' : 'desc';
  }
  function sortTh(scope, curCol, curDir, col, label, isNum) {
    const active = curCol === col;
    const cls = 'th-sort-btn' + (active ? (curDir === 'desc' ? ' is-desc' : ' is-asc') : '');
    const ariaSort = active ? (curDir === 'desc' ? 'descending' : 'ascending') : 'none';
    return '<th' + (isNum ? ' class="n"' : '') + ' aria-sort="' + ariaSort + '">' +
      '<button type="button" class="' + cls + '" data-sort-scope="' + scope + '" data-sort-col="' + TFT.esc(col) + '" title="点击按' + TFT.esc(label) + '升序/降序切换">' +
        '<span>' + TFT.esc(label) + '</span>' +
        '<span class="th-sort-arrows" aria-hidden="true"><i class="arr-up">▲</i><i class="arr-dn">▼</i></span>' +
      '</button></th>';
  }
  function sampleFilterHTML(scope, minVal) {
    return '<span class="emb-sample-filter" role="group" aria-label="样本数筛选">' +
      '<span class="emb-sf-lbl">样本筛选</span>' +
      SAMPLE_FILTERS.map((v) => {
        const on = minVal === v;
        const txt = v === 0 ? '全部' : '≥ ' + v;
        const tip = v === 0 ? '显示全部记录（含低样本）' : '仅保留样本数 ≥ ' + v + ' 场的统计记录';
        return '<button type="button" class="emb-sf-btn' + (on ? ' on' : '') + '" data-sf-scope="' + scope + '" data-min-sample="' + v + '" aria-pressed="' + String(on) + '" title="' + TFT.esc(tip) + '">' + TFT.esc(txt) + '</button>';
      }).join('') +
      '</span>';
  }
  function applyMinSample(arr, minVal) {
    if (!(minVal > 0)) return arr;
    return arr.filter((x) => x && x.n != null && Number.isFinite(Number(x.n)) && Number(x.n) >= minVal);
  }
  function syncBuilderControls() {
    const cb = el('hide-low-sample');
    if (cb) cb.checked = state.builderMinSample === 50;
    const bs = el('builder-sort');
    if (bs && ['delta', 'place', 'count', 't4', 'won'].indexOf(state.builderSort) >= 0) {
      bs.value = state.builderSort;
    }
  }
  const unitCache = new Map();
  let currentUnitData = null, loadToken = 0;

  /* ================= chrome ================= */
  function renderChrome() {
    const idx = idxData(), man = TFT.data.manifest || {};
    const patch = TFT.latestPatch(man) || '—';
    TFT.applyPatchChrome(man);
    const vp = el('ver-pill-label');
    if (vp) vp.textContent = patch;
    const sv = el('src-ver-body');
    if (sv) {
      const srcs = (man.sources || {});
      const rows = ['datatft', 'tactics', 'opgg', 'metatft', 'tftlabs', 'lolchess', 'tftacademy'].filter((k) => srcs[k]);
      sv.innerHTML = rows.map((k) => {
        const s = srcs[k] || {};
        return '<div class="src-ver-row"><span class="src-ver-name">' + TFT.esc(TFT.sourceName(k)) + '</span>' +
          '<span class="src-ver-patch">' + TFT.esc(s.patch || '版本未提供') + '</span></div>';
      }).join('') + '<div class="src-ver-note">每日 12:00（北京时间）自动更新。</div>';
    }
    const units = idx.units || [], metas = Object.keys(idx.item_meta || {}).length;
    const kpis = [['当前版本', patch], ['收录棋子', String(units.length)], ['装备条目', String(metas)], ['数据来源', '4 平台'], ['更新时间', TFT.fmtTime(idx.generated_at)]];
    const kpi = el('kpi');
    if (kpi) kpi.innerHTML = kpis.map((p, i) => '<span class="kpi-item' + (i === 0 ? ' gold' : '') + '">' + TFT.esc(p[0]) + ' <b>' + TFT.esc(p[1]) + '</b></span>').join('');
    const cals = [
      ['Tactics.tools', '钻石+ 段位 · 近 19.1d · 当前补丁，单件装备主口径'],
      ['MetaTFT', '外服 · 钻石+ 段位 · 近 2 天，含单件、神器与三神装'],
      ['OP.GG', '全球 · 铂金+ 段位 · 近 72h，神器与单件补充口径'],
      ['DataTFT', '国服 · 翡翠+ 段位 · 近 5 天，光明装备与国服环境'],
      ['差值 Δ', '负值为场均名次提升，正值为下降；越小越强'],
      ['神装匹配', '精准多重集筛选三神装样本，重复件按序匹配'],
      ['神器筛选', '含奥恩神器、光明装备与转职纹章的单件统计'],
      ['小样本提醒', '样本 < 50 场标记低样本并弱化显示'],
      ['统计口径', '各平台口径独立展示，不做跨平台混算']
    ];
    const cg = el('cal-grid');
    if (cg) cg.innerHTML = cals.map((c) => '<div class="cal-card"><div class="k">' + TFT.esc(c[0]) + '</div><div class="v">' + TFT.esc(c[1]) + '</div></div>').join('');
    TFT.renderFooter('<div><b>装备数据说明</b>：单件、神器与三神装数值分别来自 Tactics.tools、MetaTFT、OP.GG 与 DataTFT，按各自统计环境展示。</div>');
  }

  /* ================= unit picker ================= */
  function renderCosts() {
    const box = el('unit-costs');
    if (!box) return;
    const units = idxData().units || [], costs = ['all', '1', '2', '3', '4', '5', '7'];
    box.innerHTML = costs.map((c) => {
      const n = c === 'all' ? units.length : units.filter((u) => String(u.cost) === c).length;
      const label = c === 'all' ? '全部 ' + units.length : c + '费';
      return '<button type="button" class="chip' + (state.cost === c ? ' on' : '') + '" data-cost="' + c + '">' +
        TFT.esc(label) + (c === 'all' ? '' : ' ' + n) + '</button>';
    }).join('');
  }

  function renderUnitGrid() {
    const grid = el('unit-grid');
    if (!grid) return;
    const all = sortedUnits(), q = state.q.trim().toLowerCase();
    const list = all.filter((u) => {
      if (state.cost !== 'all' && String(u.cost) !== state.cost) return false;
      if (!q) return true;
      return ((u.cn || '') + ' ' + (u.en || '') + ' ' + (u.key || '')).toLowerCase().indexOf(q) >= 0;
    });
    const cnt = el('unit-count');
    if (cnt) cnt.textContent = '显示 ' + list.length + ' / ' + all.length + ' 位';
    grid.innerHTML = list.length ? list.map((u) => {
      const place = u.tactics && u.tactics.place != null ? u.tactics.place.toFixed(2) : '—';
      return '<button type="button" class="unit-tile' + (u.key === state.unitKey ? ' on' : '') + '" data-cost="' +
        TFT.esc(String(u.cost)) + '" data-key="' + TFT.esc(u.key) + '">' +
        imgTag(u.icon, u.cn || u.key, 44, '棋') +
        '<span class="ut-name">' + TFT.esc(u.cn || u.key) + '</span>' +
        '<span class="ut-place">' + TFT.esc(place) + '</span></button>';
    }).join('') : '<div class="empty">未找到匹配的棋子</div>';
  }

  /* ================= lazy loader ================= */
  function setWorkspaceVisible(show) {
    ['builder-card', 'item-tabs', 'item-tab-panel'].forEach((id) => {
      const n = el(id);
      if (n) n.hidden = !show;
    });
  }
  function renderNoSelection() {
    state.unitKey = '';
    state.picked = [];
    currentUnitData = null;
    const tiles = document.querySelectorAll('.unit-tile');
    for (let i = 0; i < tiles.length; i++) tiles[i].classList.remove('on');
    const banner = el('unit-banner');
    if (banner) banner.innerHTML = '<div class="empty" style="width:100%">在上方选择一枚棋子，查看三神装、神器推荐与已有装备补装。</div>';
    setWorkspaceVisible(false);
  }
  async function selectUnit(key, keepPicked) {
    const u = findUnit(key);
    if (!u) return;
    state.unitKey = key;
    if (!keepPicked) state.picked = [];
    const want = '#u=' + encodeURIComponent(key);
    if (window.location.hash !== want) {
      try { history.replaceState(null, '', window.location.pathname + window.location.search + want); } catch (e) { /* file:// 下忽略 */ }
    }
    const tiles = document.querySelectorAll('.unit-tile');
    for (let i = 0; i < tiles.length; i++) tiles[i].classList.toggle('on', tiles[i].getAttribute('data-key') === key);
    const token = ++loadToken;
    let data = unitCache.get(key);
    if (!data) {
      const banner = el('unit-banner');
      if (banner) banner.innerHTML = '<div class="empty">加载 ' + TFT.esc(u.cn || key) + ' 装备数据…</div>';
      try {
        data = await TFT.fetchJSON('unit-items/' + key);
      } catch (e) {
        if (token === loadToken && banner) {
          banner.innerHTML = '<div class="empty">装备数据加载失败：' +
            TFT.esc((e && e.message) || String(e)) + '</div>';
        }
        return;
      }
      if (!data) { if (token === loadToken && banner) banner.innerHTML = '<div class="empty">该棋子暂无装备数据</div>'; return; }
      unitCache.set(key, data);
    }
    if (token !== loadToken) return;
    currentUnitData = data;
    if (!hasItems(currentUnitData[state.src])) {
      state.src = ['tactics', 'metatft', 'opgg', 'datatft'].find((k) => hasItems(currentUnitData[k])) || 'tactics';
    }
    setWorkspaceVisible(true);
    renderBanner();
    renderBuilder();
    renderTabs();
  }

  function srcPill(label, d) {
    const b = d && d.base;
    if (!b) return '<span>' + TFT.esc(label) + ' <b>—</b></span>';
    return '<span>' + TFT.esc(label) + ' <b>' + (b.place != null ? b.place.toFixed(2) : '—') + '</b>' +
      (b.count ? ' · ' + Number(b.count).toLocaleString('zh-CN') + '场' : '') + '</span>';
  }

  function renderBanner() {
    const box = el('unit-banner');
    if (!box || !currentUnitData) return;
    const u = findUnit(state.unitKey) || {};
    const srcLabels = { tactics: 'Tactics.tools 外服 钻石+', metatft: 'MetaTFT 钻石+ 近2天', opgg: 'OP.GG 全球 铂金+', datatft: 'DataTFT 国服 翡翠+' };
    const srcs = ['tactics', 'metatft', 'opgg', 'datatft'].map((k) =>
      '<button type="button" class="src-sw' + (state.src === k ? ' on' : '') + '" data-src="' + k + '"' +
      (!hasItems(currentUnitData[k]) ? ' disabled' : '') + '>' +
      srcLabels[k] + '</button>').join('');
    box.innerHTML = '<div class="ub-left">' + imgTag(u.icon, u.cn || state.unitKey, 56, '棋', 'ub-avatar') +
      '<div class="ub-info"><div class="ub-name">' + TFT.esc(u.cn || state.unitKey) +
      '<span class="ub-en">' + TFT.esc(u.en || '') + '</span></div>' +
      '<div class="ub-meta">' + TFT.esc((u.cost || '?') + ' 费') +
      (u.traits ? ' · ' + TFT.esc(u.traits.join(' / ')) : '') + '</div></div></div>' +
      '<div class="ub-srcs">' +
      srcPill('Tactics', currentUnitData.tactics) + srcPill('MetaTFT', currentUnitData.metatft) + srcPill('OP.GG', currentUnitData.opgg) + srcPill('DataTFT', currentUnitData.datatft) +
      '<div class="src-switch">' + srcs + '</div></div>';
  }

  /* ================= events ================= */
  function bindEvents() {
    const q = el('unit-q');
    if (q) q.addEventListener('input', () => { state.q = q.value || ''; renderUnitGrid(); });
    const costs = el('unit-costs');
    if (costs) costs.addEventListener('click', (e) => {
      const b = e.target.closest('[data-cost]');
      if (!b) return;
      state.cost = b.getAttribute('data-cost');
      renderCosts(); renderUnitGrid();
    });
    const grid = el('unit-grid');
    if (grid) grid.addEventListener('click', (e) => {
      const b = e.target.closest('.unit-tile');
      if (b) selectUnit(b.getAttribute('data-key'), false);
    });
    const banner = el('unit-banner');
    if (banner) banner.addEventListener('click', (e) => {
      const b = e.target.closest('.src-sw');
      if (!b || b.disabled) return;
      state.src = b.getAttribute('data-src');
      renderBanner(); renderBuilder(); renderTabs();
    });

    const clear = el('clear-slots');
    if (clear) clear.addEventListener('click', () => { state.picked = []; renderBuilder(); });
    const hideLow = el('hide-low-sample');
    if (hideLow) hideLow.addEventListener('change', function () {
      state.hideLow = !!this.checked;
      state.builderMinSample = this.checked ? 50 : 0;
      renderBuilder();
    });
    const bsort = el('builder-sort');
    if (bsort) bsort.addEventListener('change', function () {
      state.builderSort = this.value;
      state.builderSortDir = defaultSortDir(this.value);
      renderBuilder();
    });
    const iq = el('item-q');
    if (iq) iq.addEventListener('input', () => { state.itemQ = iq.value || ''; renderBuilder(); });

    const card = el('builder-card');
    if (card) card.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm-slot]');
      if (rm) {
        const i = Number(rm.getAttribute('data-rm-slot'));
        if (!Number.isNaN(i)) state.picked.splice(i, 1);
        renderBuilder(); return;
      }
      const ic = e.target.closest('[data-icat]');
      if (ic) { state.itemCat = ic.getAttribute('data-icat'); renderBuilder(); return; }
      const pk = e.target.closest('.item-pick-btn[data-item]');
      if (pk) { togglePick(pk.getAttribute('data-item')); return; }
      const art = e.target.closest('.art-card[data-art]');
      if (art) { togglePick(art.getAttribute('data-art')); return; }
      const ad = e.target.closest('[data-add-item]');
      if (ad) {
        const k = ad.getAttribute('data-add-item');
        if (k) state.picked = state.picked.length ? [state.picked[0], k] : [k];
        renderBuilder(); return;
      }
      const ul = e.target.closest('[data-unhide-low]');
      if (ul) {
        state.hideLow = false;
        state.builderMinSample = 0;
        syncBuilderControls();
        renderBuilder(); return;
      }
      const sbtn = e.target.closest('.th-sort-btn[data-sort-scope="builder"]');
      if (sbtn) {
        const col = sbtn.getAttribute('data-sort-col');
        if (state.builderSort === col) state.builderSortDir = state.builderSortDir === 'asc' ? 'desc' : 'asc';
        else { state.builderSort = col; state.builderSortDir = defaultSortDir(col); }
        syncBuilderControls();
        renderBuilder(); return;
      }
      const sf = e.target.closest('.emb-sf-btn[data-sf-scope="builder"]');
      if (sf) {
        const v = Number(sf.getAttribute('data-min-sample')) || 0;
        state.builderMinSample = v;
        state.hideLow = v === 50;
        syncBuilderControls();
        renderBuilder(); return;
      }
    });

    const tabs = el('item-tabs');
    if (tabs) tabs.addEventListener('click', (e) => {
      const b = e.target.closest('.tab-btn[data-tab]');
      if (!b) return;
      state.tab = b.getAttribute('data-tab');
      renderTabs();
    });

    const panel = el('item-tab-panel');
    if (panel) {
      panel.addEventListener('click', (e) => {
        const pre = e.target.closest('[data-prefill]');
        if (pre) {
          state.picked = String(pre.getAttribute('data-prefill') || '').split('|').filter(Boolean).slice(0, 2);
          renderBuilder(); return;
        }
        const use = e.target.closest('[data-use-single]');
        if (use && use.getAttribute('data-use-single')) {
          state.picked = [use.getAttribute('data-use-single')];
          renderBuilder(); return;
        }
        const sbtn = e.target.closest('.th-sort-btn[data-sort-scope="tab"]');
        if (sbtn) {
          const col = sbtn.getAttribute('data-sort-col');
          if (state.tabSort === col) state.tabSortDir = state.tabSortDir === 'asc' ? 'desc' : 'asc';
          else { state.tabSort = col; state.tabSortDir = defaultSortDir(col); }
          renderTabs(); return;
        }
        const sf = e.target.closest('.emb-sf-btn[data-sf-scope="tab"]');
        if (sf) {
          state.tabMinSample = Number(sf.getAttribute('data-min-sample')) || 0;
          renderTabs(); return;
        }
        const rst = e.target.closest('[data-reset-tab-sample]');
        if (rst) {
          state.tabMinSample = 0;
          renderTabs();
        }
      });
      panel.addEventListener('change', (e) => {
        const s = e.target.closest('#tab-sort');
        if (!s) return;
        state.tabSort = s.value;
        state.tabSortDir = defaultSortDir(s.value);
        renderTabs();
      });
    }

    window.addEventListener('hashchange', () => {
      const m = /[?&#]u=([^&]+)/.exec(window.location.hash);
      const key = m ? decodeURIComponent(m[1]) : '';
      if (key && key !== state.unitKey && findUnit(key)) selectUnit(key, false);
    });
  }

  /* ================= init ================= */
  async function init() {
    renderChrome();
    renderCosts();
    renderUnitGrid();
    bindEvents();
    const m = /[?&#]u=([^&]+)/.exec(window.location.hash);
    const hashKey = m ? decodeURIComponent(m[1]) : '';
    const units = idxData().units || [];
    const has = (k) => units.some((u) => u.key === k);
    if (has(hashKey)) await selectUnit(hashKey, true);
    else renderNoSelection();
    window.__tftPage = { page: 'items', ready: true };
  }

  window.__itemsPage = {
    selectUnit: selectUnit,
    getState: () => ({ unitKey: state.unitKey, src: state.src, picked: [...state.picked], tab: state.tab })
  };
  /* __PART2_BUILDER__ */
  function srcObj(d, k) { return (d && d[k]) || null; }
  function fmtPct(v) { return v == null || Number.isNaN(Number(v)) ? '—' : Number(v).toFixed(1) + '%'; }
  function fmtNum2(v) { return v == null || Number.isNaN(Number(v)) ? '—' : Number(v).toFixed(2); }
  function fmtCnt(n) { return n == null ? '—' : Number(n).toLocaleString('zh-CN'); }
  function rateOf(n, base) { return (base && base.count) ? (n / base.count * 100) : null; }
  function trioIconsHTML(ks) {
    return '<span class="trio-icons">' + (ks || []).map((k) => '<span title="' + TFT.esc(itemMeta(k).cn) + '">' + itemImg(k, 22) + '</span>').join('') + '</span>';
  }
  function itemCellHTML(k) {
    const m = itemMeta(k);
    return '<span class="item-cell">' + itemImg(k, 24) + '<span>' + TFT.esc(m.cn) + '</span></span>';
  }
  function sortRows(arr, by, dir) {
    const d = dir || defaultSortDir(by);
    const sign = d === 'desc' ? -1 : 1;
    const fieldMap = { place: 'p', delta: 'd', count: 'n', won: 'w', t4: 't4' };
    const fk = fieldMap[by] || 'd';
    return arr.slice().sort((a, b) => {
      const avRaw = a ? a[fk] : null;
      const bvRaw = b ? b[fk] : null;
      const av = avRaw != null && Number.isFinite(Number(avRaw)) ? Number(avRaw) : null;
      const bv = bvRaw != null && Number.isFinite(Number(bvRaw)) ? Number(bvRaw) : null;
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (av !== bv) return (av - bv) * sign;
      const ap = a.p != null ? Number(a.p) : Infinity;
      const bp = b.p != null ? Number(b.p) : Infinity;
      if (ap !== bp) return ap - bp;
      return (Number(b.n) || 0) - (Number(a.n) || 0);
    });
  }
  function togglePick(k) {
    if (!k) return;
    if (state.picked.length < 2) state.picked.push(k);
    else state.picked[1] = k;
    renderBuilder();
  }
  function renderBuilder() {
    const srcD = srcObj(currentUnitData, state.src);
    const srcItems = (srcD && srcD.items) || [];
    const srcPairs = (srcD && srcD.pairs) || [];
    const srcTrios = (srcD && srcD.trios) || [];
    const statByK = new Map(srcItems.map((x) => [x.k, x]));

    const sb = el('slot-bar');
    if (sb) {
      sb.innerHTML = [0, 1].map((i) => {
        const k = state.picked[i];
        if (!k) return '<span id="slot-' + (i + 1) + '" class="slot-pill">' + (i === 0 ? '槽位 1（点击下方装备）' : '槽位 2（可选）') + '</span>';
        return '<span id="slot-' + (i + 1) + '" class="slot-pill filled">' + itemImg(k, 20) +
          '<span>' + TFT.esc(itemMeta(k).cn) + '</span>' +
          '<button type="button" class="chip" data-rm-slot="' + i + '" aria-label="移除">×</button></span>';
      }).join('');
    }
    const clr = el('clear-slots');
    if (clr) clr.disabled = state.picked.length === 0;

    const ic = el('item-cats');
    if (ic) {
      const cats = [['hot', '热门适配'], ['standard', '常规成装'], ['artifact', '神器'], ['radiant', '光明'], ['emblem', '转职']];
      ic.innerHTML = cats.map((c) => '<button type="button" class="chip' + (state.itemCat === c[0] ? ' on' : '') + '" data-icat="' + c[0] + '">' + c[1] + '</button>').join('');
    }

    const pk = el('item-picker');
    if (pk) {
      const q = state.itemQ.trim().toLowerCase();
      let keys = [];
      if (state.itemCat === 'hot') {
        keys = srcItems.map((x) => x.k).filter((k) => itemMeta(k).cat !== 'other');
        if (state.picked.length === 1) {
          const co = new Map();
          srcTrios.forEach((t) => {
            if (!containsMultiset(t.ks, state.picked)) return;
            remainingItems(t.ks, state.picked).forEach((rk) => co.set(rk, (co.get(rk) || 0) + (t.n || 0)));
          });
          keys.sort((a, b) => ((co.get(b) || 0) - (co.get(a) || 0)) || (((statByK.get(b) || {}).n || 0) - ((statByK.get(a) || {}).n || 0)));
        }
        keys = keys.slice(0, 32);
      } else {
        const seen = new Set();
        srcItems.forEach((x) => { if (itemMeta(x.k).cat === state.itemCat) { seen.add(x.k); keys.push(x.k); } });
        Object.keys(idxData().item_meta || {}).forEach((k) => { if (!seen.has(k) && itemMeta(k).cat === state.itemCat) keys.push(k); });
        keys = keys.slice(0, 48);
      }
      if (q) keys = keys.filter((k) => { const m = itemMeta(k); return ((m.cn || '') + ' ' + (m.en || '') + ' ' + k).toLowerCase().indexOf(q) >= 0; });
      pk.innerHTML = keys.length ? keys.map((k) => {
        const m = itemMeta(k), st = statByK.get(k);
        return '<button type="button" class="item-pick-btn' + (state.picked.indexOf(k) >= 0 ? ' on' : '') + '" data-item="' + TFT.esc(k) + '">' +
          itemImg(k, 20) + '<span>' + TFT.esc(m.cn) + '</span>' + (st && st.d != null ? ' ' + fmtDelta(st.d) : '') + '</button>';
      }).join('') : '<div class="empty">无匹配装备</div>';
    }

    const res = el('builder-result');
    if (!res) return;
    if (!srcD) { res.innerHTML = '<div class="empty">当前数据源暂无该棋子构筑统计</div>'; return; }

    if (state.picked.length === 0) {
      let arts = srcItems.filter((x) => itemMeta(x.k).cat === 'artifact');
      const strong = arts.filter((x) => x.n >= 50);
      arts = sortRows(strong.length ? strong : arts, 'delta').slice(0, 6);
      if (!arts.length) arts = ((findUnit(state.unitKey) || {}).top_artifacts || []).slice(0, 6);
      res.innerHTML = arts.length
        ? '<div id="art-highlight"><div class="small" style="font-weight:700;margin-bottom:4px">推荐神器（点击填入）</div><div class="art-strip">' +
          arts.map((x) => '<button type="button" class="art-card" data-art="' + TFT.esc(x.k) + '">' + itemImg(x.k, 30) +
            '<div style="min-width:0"><div class="art-name">' + TFT.esc(itemMeta(x.k).cn) + '</div>' +
            '<div class="art-meta">均名 ' + fmtNum2(x.p) + ' · Δ ' + fmtDelta(x.d) + ' · ' + fmtCnt(x.n) + '场</div></div></button>').join('') + '</div></div>'
        : '<div class="small">点击上方装备即可查询 1–2 件已有装备的最优补装方案。</div>';
      return;
    }

    if (state.picked.length === 1) {
      const allP = srcPairs.filter((p) => containsMultiset(p.ks, state.picked));
      const pSum = allP.reduce((s, x) => s + (x.n || 0), 0);
      const pFilt = applyMinSample(allP, state.builderMinSample);
      const pList = sortRows(pFilt, state.builderSort, state.builderSortDir).slice(0, 20);
      const pCountTxt = state.builderMinSample > 0
        ? '展示 ' + pList.length + ' / ' + allP.length + ' 种 · 合计 ' + fmtCnt(pSum) + ' 场'
        : '共 ' + pList.length + ' 种 · 合计 ' + fmtCnt(pSum) + ' 场';
      const pHead = '<div class="emb-panel-head"><div class="emb-panel-info"><b>最佳第 2 件搭档</b><span class="small">（' + pCountTxt + '）</span></div>' +
        sampleFilterHTML('builder', state.builderMinSample) + '</div>';
      const bTh = (col, label) => sortTh('builder', state.builderSort, state.builderSortDir, col, label, true);
      const pHtml = pList.length ? pHead +
        '<div class="scroll"><table id="second-item-table"><thead><tr><th>推荐第 2 件</th><th>类别</th>' +
        bTh('count', '条件出场') + bTh('count', '样本数') + bTh('place', '场均排名') + bTh('delta', '差值 Δ') + bTh('t4', '前四率') + bTh('won', '登顶率') +
        '<th class="c">操作</th></tr></thead><tbody>' +
        pList.map((p) => {
          const bk = remainingItems(p.ks, state.picked)[0] || p.ks[0];
          return '<tr' + (p.n < 50 ? ' class="low-row"' : '') + '><td>' + itemCellHTML(bk) + '</td><td>' + catTag(itemMeta(bk).cat) + '</td>' +
            '<td class="n">' + fmtPct(pSum ? p.n / pSum * 100 : null) + '</td><td class="n">' + fmtCnt(p.n) + '</td>' +
            '<td class="n"><b>' + fmtNum2(p.p) + '</b></td><td class="n">' + fmtDelta(p.d) + '</td>' +
            '<td class="n">' + fmtPct(p.t4) + '</td><td class="n">' + fmtPct(p.w) + '</td>' +
            '<td class="c"><button type="button" class="chip" data-add-item="' + TFT.esc(bk) + '">设为第2件</button></td></tr>';
        }).join('') + '</tbody></table></div>'
        : (allP.length === 0 && srcTrios.length > 0
          ? pHead + '<div class="small">OP.GG 仅提供单件与完整三神装统计（暂不单独拆出两件套）；以下展示含所选装备的热门三神装，点右侧按钮可快速设第 2 件再查第 3 件。</div>'
          : pHead + '<div class="empty">暂无符合条件的两件套搭档' + (state.builderMinSample > 0 && allP.length ? ' <button type="button" class="chip" data-unhide-low="1">显示全部样本</button>' : '') + '</div>');

      const allT = srcTrios.filter((t) => containsMultiset(t.ks, state.picked));
      const tSum = allT.reduce((s, x) => s + (x.n || 0), 0);
      const tFilt = applyMinSample(allT, state.builderMinSample);
      const tList = sortRows(tFilt, state.builderSort, state.builderSortDir).slice(0, 12);
      const needAction = allP.length === 0;
      const tHtml = tList.length ? '<div class="small" style="margin:12px 0 6px"><b>含已有装备的热门三神装</b>（展示前 ' + tList.length + ' / ' + allT.length + ' 组）</div>' +
        '<div class="scroll"><table><thead><tr><th>完整三神装</th>' +
        bTh('count', '条件出场') + bTh('count', '样本数') + bTh('place', '场均排名') + bTh('delta', '差值 Δ') + bTh('t4', '前四率') + bTh('won', '登顶率') +
        (needAction ? '<th class="c">操作</th>' : '') + '</tr></thead><tbody>' +
        tList.map((t) => {
          const nk = needAction ? (remainingItems(t.ks, state.picked)[0] || '') : '';
          return '<tr' + (t.n < 50 ? ' class="low-row"' : '') + '><td>' + trioIconsHTML(t.ks) + '</td>' +
            '<td class="n">' + fmtPct(tSum ? t.n / tSum * 100 : null) + '</td><td class="n">' + fmtCnt(t.n) + '</td>' +
            '<td class="n"><b>' + fmtNum2(t.p) + '</b></td><td class="n">' + fmtDelta(t.d) + '</td>' +
            '<td class="n">' + fmtPct(t.t4) + '</td><td class="n">' + fmtPct(t.w) + '</td>' +
            (needAction ? '<td class="c">' + (nk ? '<button type="button" class="chip" data-add-item="' + TFT.esc(nk) + '">选第2件</button>' : '—') + '</td>' : '') + '</tr>';
        }).join('') + '</tbody></table></div>' : '';
      res.innerHTML = pHtml + tHtml;
      return;
    }

    const all3 = srcTrios.filter((t) => containsMultiset(t.ks, state.picked));
    const sum3 = all3.reduce((s, x) => s + (x.n || 0), 0);
    const filt3 = applyMinSample(all3, state.builderMinSample);
    const list3 = sortRows(filt3, state.builderSort, state.builderSortDir);
    const bTh3 = (col, label) => sortTh('builder', state.builderSort, state.builderSortDir, col, label, true);
    const head3 = '<div class="emb-panel-head"><div class="emb-panel-info"><b>最佳第 3 件装备推荐</b><span class="small">（' +
      (state.builderMinSample > 0 ? '展示 ' + list3.length + ' / ' + all3.length + ' 种' : '共 ' + list3.length + ' 种搭配') +
      ' · 合计 ' + fmtCnt(sum3) + ' 场）</span></div>' + sampleFilterHTML('builder', state.builderMinSample) + '</div>';
    if (!list3.length) {
      res.innerHTML = head3 + '<div class="empty">当前筛选下未收录该双件组合的三神装样本，可降低样本阈值、切换数据源或调整已有装备。' +
        (state.builderMinSample > 0 && all3.length ? ' <button type="button" class="chip" data-unhide-low="1">显示全部样本</button>' : '') + '</div>';
      return;
    }
    res.innerHTML = head3 +
      '<div class="scroll"><table id="third-item-table"><thead><tr><th>推荐第 3 件</th><th>类别</th><th>完整三神装</th>' +
      bTh3('count', '条件出场') + bTh3('count', '样本数') + bTh3('place', '场均排名') + bTh3('delta', '差值 Δ') + bTh3('t4', '前四率') + bTh3('won', '登顶率') +
      '</tr></thead><tbody>' +
      list3.map((t) => {
        const ck = remainingItems(t.ks, state.picked)[0] || t.ks[2];
        return '<tr' + (t.n < 50 ? ' class="low-row"' : '') + '><td>' + itemCellHTML(ck) + '</td><td>' + catTag(itemMeta(ck).cat) + '</td>' +
          '<td>' + trioIconsHTML(t.ks) + '</td><td class="n">' + fmtPct(sum3 ? t.n / sum3 * 100 : null) + '</td>' +
          '<td class="n">' + fmtCnt(t.n) + '</td><td class="n"><b>' + fmtNum2(t.p) + '</b></td>' +
          '<td class="n">' + fmtDelta(t.d) + '</td><td class="n">' + fmtPct(t.t4) + '</td><td class="n">' + fmtPct(t.w) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  function renderTabs() {
    const tb = el('item-tabs'), panel = el('item-tab-panel');
    if (!tb || !panel) return;
    const srcD = srcObj(currentUnitData, state.src);
    const srcItems = (srcD && srcD.items) || [];
    const srcTrios = (srcD && srcD.trios) || [];
    const counts = {
      trios: srcTrios.length,
      artifact: srcItems.filter((x) => itemMeta(x.k).cat === 'artifact').length,
      standard: srcItems.filter((x) => itemMeta(x.k).cat === 'standard').length,
      radiant: srcItems.filter((x) => itemMeta(x.k).cat === 'radiant').length,
      emblem: srcItems.filter((x) => itemMeta(x.k).cat === 'emblem').length
    };
    const tabs = [
      ['trios', '三神装推荐'], ['artifact', '神器推荐'], ['standard', '常规成装'],
      ['radiant', '光明装备'], ['emblem', '转职纹章']
    ];
    tb.innerHTML = tabs.map((t) => '<button type="button" class="tab-btn' + (state.tab === t[0] ? ' on' : '') + '" data-tab="' + t[0] + '" role="tab" aria-selected="' + (state.tab === t[0]) + '">' + t[1] + ' (' + counts[t[0]] + ')</button>').join('');

    if (!srcD) { panel.innerHTML = '<div class="empty">当前数据源暂无统计数据</div>'; return; }
    const baseTabList = state.tab === 'trios'
      ? srcTrios
      : srcItems.filter((x) => itemMeta(x.k).cat === state.tab);
    const filteredTabList = applyMinSample(baseTabList, state.tabMinSample);
    const totalCount = baseTabList.length;
    const shownCount = state.tab === 'trios' ? Math.min(filteredTabList.length, 60) : filteredTabList.length;
    const countTxt = state.tabMinSample > 0
      ? '共 ' + shownCount + ' / ' + totalCount + ' 条'
      : '共 ' + totalCount + ' 条';
    const tTh = (col, label) => sortTh('tab', state.tabSort, state.tabSortDir, col, label, true);
    const sortBar = '<div class="toolbar">' +
      '<span class="count" style="margin-left:0">' + countTxt + '</span>' +
      sampleFilterHTML('tab', state.tabMinSample) +
      '<select id="tab-sort" class="ctl" aria-label="列表排序">' +
      [['count', '出场 / 样本 ↓'], ['delta', '差值 Δ ↑'], ['place', '场均排名 ↑'], ['t4', '前四率 ↓'], ['won', '登顶率 ↓']].map((o) =>
        '<option value="' + o[0] + '"' + (state.tabSort === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') +
      '</select></div>';

    if (state.tab === 'trios') {
      const list = sortRows(filteredTabList, state.tabSort, state.tabSortDir).slice(0, 60);
      panel.innerHTML = sortBar + (list.length
        ? '<div class="scroll"><table id="trios-table"><thead><tr><th>完整三神装</th>' +
          tTh('count', '出场率') + tTh('count', '样本数') + tTh('place', '场均排名') + tTh('delta', '差值 Δ') + tTh('t4', '前四率') + tTh('won', '登顶率') +
          '<th class="c">操作</th></tr></thead><tbody>' +
          list.map((t) => '<tr' + (t.n < 50 ? ' class="low-row"' : '') + '><td>' + trioIconsHTML(t.ks) + '</td>' +
            '<td class="n">' + fmtPct(rateOf(t.n, srcD.base)) + '</td><td class="n">' + fmtCnt(t.n) + '</td>' +
            '<td class="n"><b>' + fmtNum2(t.p) + '</b></td><td class="n">' + fmtDelta(t.d) + '</td>' +
            '<td class="n">' + fmtPct(t.t4) + '</td><td class="n">' + fmtPct(t.w) + '</td>' +
            '<td class="c"><button type="button" class="chip" data-prefill="' + TFT.esc((t.ks || []).slice(0, 2).join('|')) + '">填入前2件</button></td></tr>').join('') +
          '</tbody></table></div>'
        : (state.tabMinSample > 0 && totalCount > 0
          ? '<div class="empty">当前样本筛选（≥ ' + TFT.esc(state.tabMinSample) + ' 场）下暂无三神装样本。<button type="button" class="chip" data-reset-tab-sample="1" style="margin-left:6px">显示全部</button></div>'
          : '<div class="empty">暂无三神装样本</div>'));
      return;
    }

    const list = sortRows(filteredTabList, state.tabSort, state.tabSortDir);
    const isStd = state.tab === 'standard';
    const otherKeys = ['tactics', 'metatft', 'opgg', 'datatft'].filter((k) => k !== state.src);
    const altLabels = { tactics: 'Tactics 均名', metatft: 'MetaTFT 均名', opgg: 'OP.GG 均名/出场', datatft: 'DataTFT 均名' };
    const altMaps = otherKeys.map((k) => new Map((((currentUnitData && currentUnitData[k]) || {}).items || []).map((x) => [x.k, x])));

    panel.innerHTML = sortBar + (list.length
      ? '<div class="scroll"><table id="single-items-table"><thead><tr><th>装备</th>' +
        tTh('count', '出场率') + tTh('count', '样本数') + tTh('place', '场均排名') + tTh('delta', '差值 Δ') + tTh('t4', '前四率') + tTh('won', '登顶率') +
        (isStd ? otherKeys.map((k) => '<th class="n">' + altLabels[k] + '</th>').join('') : '') + '<th class="c">操作</th></tr></thead><tbody>' +
        list.map((x) => {
          const als = isStd ? altMaps.map((m) => m.get(x.k)) : [];
          return '<tr' + (x.n < 50 ? ' class="low-row"' : '') + '><td>' + itemCellHTML(x.k) + '</td>' +
            '<td class="n">' + fmtPct(rateOf(x.n, srcD.base)) + '</td><td class="n">' + fmtCnt(x.n) + '</td>' +
            '<td class="n"><b>' + fmtNum2(x.p) + '</b></td><td class="n">' + fmtDelta(x.d) + '</td>' +
            '<td class="n">' + fmtPct(x.t4) + '</td><td class="n">' + fmtPct(x.w) + '</td>' +
            (isStd ? als.map((al, i) => {
              const k = otherKeys[i];
              if (k === 'opgg') return '<td class="n">' + (al ? fmtNum2(al.p) + ' / ' + fmtPct(al.pct) : '—') + '</td>';
              return '<td class="n">' + (al ? fmtNum2(al.p) : '—') + '</td>';
            }).join('') : '') +
            '<td class="c"><button type="button" class="chip" data-use-single="' + TFT.esc(x.k) + '">设为已有</button></td></tr>';
        }).join('') + '</tbody></table></div>'
      : (state.tabMinSample > 0 && totalCount > 0
        ? '<div class="empty">当前样本筛选（≥ ' + TFT.esc(state.tabMinSample) + ' 场）下暂无匹配装备。<button type="button" class="chip" data-reset-tab-sample="1" style="margin-left:6px">显示全部</button></div>'
        : '<div class="empty">当前分类暂无样本</div>'));
  }

  TFT.boot(['manifest', 'unit-items-index'], init);
})();
