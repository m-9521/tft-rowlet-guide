/* 共享运行时：数据加载、格式化、图标解析、棋盘与徽章渲染。零外部依赖。 */
(function () {
  const TFT = (window.TFT = {});
  TFT.data = {};

  function patchRank(p) {
    const m = String(p == null ? '' : p).match(/(\d+)\.(\d+)([a-z]?)/i);
    return m ? [Number(m[1]), Number(m[2]), (m[3] || '').toLowerCase()] : [-1, -1, ''];
  }
  function patchNewer(a, b) {
    const A = patchRank(a), B = patchRank(b);
    if (A[0] !== B[0]) return A[0] > B[0];
    if (A[1] !== B[1]) return A[1] > B[1];
    return A[2] > B[2];
  }
  TFT.latestPatch = function (man) {
    man = man || TFT.data.manifest || {};
    if (man.latest_patch) return man.latest_patch;
    const list = Object.entries(man.sources || {}).map(([s, v]) => v && v.patch).filter(Boolean);
    if (!list.length) return man.patch_family || '未提供';
    return list.slice().sort((a, b) => (patchNewer(a, b) ? -1 : patchNewer(b, a) ? 1 : 0))[0];
  };
  TFT.patchSummary = function (man) {
    man = man || TFT.data.manifest || {};
    const srcs = man.sources || {};
    const order = ['datatft', 'tactics', 'opgg', 'metatft', 'tftlabs', 'lolchess', 'tftacademy'];
    const rows = order.filter(s => srcs[s]).map(s => TFT.sourceName(s) + ' ' + (srcs[s].patch || '版本未提供'));
    const distinct = new Set(rows.map(r => r.split(' ').slice(-1)[0])).size;
    return (rows.length ? '各源补丁：' + rows.join(' · ') : '各源补丁未提供') +
      (distinct > 1 ? '（小版本并存，仅提示，不扣分、不剔除）' : '');
  };
  TFT.applyPatchChrome = function (man) {
    const label = TFT.latestPatch(man);
    const pill = document.getElementById('ver-pill-label');
    if (pill) pill.textContent = label;
    const toggle = document.getElementById('src-ver-toggle');
    if (toggle) {
      const summary = TFT.patchSummary(man);
      toggle.title = summary;
      toggle.setAttribute('aria-label', '数据源版本：' + summary);
    }
    return label;
  };

  const C = () => TFT.data.catalog || {};
  let unitsByKey = null, unitsByChess = null, itemsByKey = null, itemsByName = null, aliases = null;
  let unmappedItem = null;
  let variantIndex = null;
  let variantNameIndex = null;
  let variantSourceIndex = null;

  TFT.initCatalog = function () {
    const c = C();
    unitsByKey = new Map(); unitsByChess = new Map();
    for (const u of Object.values(c.units || {})) {
      unitsByKey.set(u.da_key, u);
      if (u.chessId != null) unitsByChess.set(String(u.chessId), u);
    }
    itemsByKey = new Map(); itemsByName = new Map();
    for (const it of Object.values(c.items || {})) {
      itemsByKey.set(it.key, it);
      if (it.name_cn) itemsByName.set(it.name_cn, it);
      if (it.name_en) itemsByName.set(it.name_en, it);
    }
    aliases = c.item_aliases || {};
    unmappedItem = new Map((c.unmapped_items || []).map(x => [x.raw, x]));
  };

  TFT.familyData = function () { return TFT.data['families-index'] || TFT.data.families || {}; };
  TFT.familyList = function () { return (TFT.familyData().families) || []; };
  TFT.familyMeta = function (id) {
    if (!variantIndex) TFT.initFamilies();
    const hit = variantIndex.get(id);
    return hit ? hit.family : (TFT.familyList().find(f => f.family_id === id) || null);
  };
  TFT.initFamilies = function () {
    variantIndex = new Map();
    variantNameIndex = new Map();
    variantSourceIndex = new Map();
    const f = TFT.familyData();
    const add = (fam, v) => {
      variantIndex.set(v.variant_id, { family: fam, variant: v });
      const k = v.source + '|' + v.source_comp_name;
      if (v.source_comp_id != null) variantSourceIndex.set(v.source + '|' + v.source_comp_id, v);
      if (!variantNameIndex.has(k)) variantNameIndex.set(k, []);
      variantNameIndex.get(k).push(v);
    };
    for (const fam of f.families || []) for (const v of fam.variants || []) add(fam, v);
    for (const u of f.unclassified || []) add(null, u);
  };
  TFT.variantOf = function (id) {
    if (!variantIndex) TFT.initFamilies();
    const hit = variantIndex.get(id);
    return hit ? hit.variant : null;
  };
  TFT.nameCnByName = function (source, raw) {
    if (!variantNameIndex) TFT.initFamilies();
    const arr = variantNameIndex.get(source + '|' + raw) || [];
    const set = new Set(arr.map(v => v.name_cn).filter(Boolean));
    return set.size === 1 ? [...set][0] : null;
  };
  TFT.variantForSide = function (x) {
    if (!x) return null;
    if (!variantSourceIndex) TFT.initFamilies();
    return (x.variant_id ? TFT.variantOf(x.variant_id) : null) ||
      (x.source_comp_id != null ? variantSourceIndex.get(x.source + '|' + x.source_comp_id) : null) ||
      TFT.variantByName(x.source, x.source_comp_name);
  };
  TFT.variantByName = function (source, raw) {
    if (!variantIndex) TFT.initFamilies();
    const arr = variantNameIndex.get(source + '|' + raw) || [];
    const codes = new Set(arr.map(v => v.team_code).filter(Boolean));
    return codes.size === 1 ? arr[0] : null;
  };
  TFT.compLabelSide = function (x) {
    const v = TFT.variantForSide(x);
    const cn = v ? v.name_cn : TFT.nameCnByName(x.source, x.source_comp_name);
    return TFT.compLabel(x.source_comp_name, cn);
  };

  TFT.fetchJSON = async function (name) {
    const r = await fetch('data/' + name + '.json');
    if (!r.ok) throw new Error('data/' + name + '.json → HTTP ' + r.status);
    return r.json();
  };
  TFT.load = async function (names) {
    try {
      const pairs = await Promise.all(names.map(async n => [n, await TFT.fetchJSON(n)]));
      for (const [n, j] of pairs) TFT.data[n] = j;
      TFT.initCatalog();
      TFT.initFamilies();
      return TFT.data;
    } catch (e) {
      TFT.fatal(e);
      throw e;
    }
  };
  TFT.ensure = async function (names) {
    const need = names.filter(n => TFT.data[n] == null);
    if (!need.length) return TFT.data;
    const pairs = await Promise.all(need.map(async n => [n, await TFT.fetchJSON(n)]));
    for (const [n, j] of pairs) {
      TFT.data[n] = j;
      if (n === 'catalog') TFT.initCatalog();
      if (n === 'families' || n === 'families-index') TFT.initFamilies();
    }
    return TFT.data;
  };
  TFT.tryLoad = async function (name) {
    try { await TFT.ensure([name]); return TFT.data[name]; } catch (e) { return null; }
  };

  const detailCache = new Map();
  TFT.loadFamilyDetail = async function (familyId) {
    if (detailCache.has(familyId)) return detailCache.get(familyId);
    const p = (async () => {
      const meta = TFT.familyMeta(familyId);
      const metaById = new Map(((meta && meta.variants) || []).map(v => [v.variant_id, v]));
      if (TFT.data.families) {
        const full = (TFT.data.families.families || []).find(f => f.family_id === familyId) ||
          (TFT.data.families.unclassified || []).find(u => u.variant_id === familyId);
        if (full) return { family: full, variants: full.variants || [full] };
      }
      const j = await TFT.fetchJSON('family/' + familyId);
      const raw = Array.isArray(j) ? j : (j.variants || (j.family && j.family.variants) || []);
      const variants = raw.map(v => Object.assign({}, metaById.get(v.variant_id) || {}, v));
      return { family: j.family || meta, variants };
    })();
    detailCache.set(familyId, p);
    try { return await p; } catch (e) { detailCache.delete(familyId); throw e; }
  };

  TFT.esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  TFT.debounce = function (fn, ms) {
    let t = null;
    return function () {
      const args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, ms == null ? 120 : ms);
    };
  };

  TFT.num = function (v, d) {
    if (v == null || Number.isNaN(Number(v))) return '未提供';
    return Number(v).toFixed(d == null ? 1 : d);
  };
  TFT.pct = function (v, d) {
    if (v == null) return '未提供';
    return TFT.num(v, d == null ? 1 : d) + '%';
  };
  TFT.signed = function (v, unit, d) {
    if (v == null) return '—';
    const n = Number(v), decimals = d == null ? 2 : d;
    const sign = n > 0 ? '+' : (n < 0 ? '−' : '±');
    return sign + Math.abs(n).toFixed(decimals) + (unit ? ' ' + unit : '');
  };
  TFT.sample = v => (v == null ? '不公开' : Number(v).toLocaleString('zh-CN'));
  TFT.metricName = { avg_place: '平均名次', top4_rate: '前四率', win_rate: '登顶率', pick_rate: '出场份额' };
  TFT.metricText = function (k, v) {
    if (v == null) return '未提供';
    if (k === 'avg_place') return TFT.num(v, 2);
    return TFT.pct(v, 1);
  };
  TFT.deltaUnit = k => (k === 'avg_place' ? '名' : '个百分点');

  /* ---------- 中文优先映射：可见文本一律中文，源品牌名保留 ---------- */
  TFT.CN = {
    region: {
      kr: '韩国', na: '北美', euw: '西欧', eune: '东欧', jp: '日本', br: '巴西',
      tw: '台服', vn: '越南', sea: '东南亚', oce: '大洋', ru: '俄罗斯', tr: '土耳其',
      lan: '拉美北', las: '拉美南', me: '中东', global: '全球', cn: '国服', unspecified: '未明示',
    },
    tier: {
      emerald: '翡翠及以上', diamond_plus: '钻石及以上', platinum_plus: '铂金及以上',
      master: '大师及以上', challenger: '王者',
    },
    window: { '5d': '近5天', '2d': '近2天', '72h': '近72小时', '24h': '近24小时', patch: '补丁累计', '7d': '近7天' },
    queue: { ranked: '排位赛' },
  };
  TFT.cn = function (kind, v) {
    if (v == null || v === '') return '未提供';
    return (TFT.CN[kind] && TFT.CN[kind][v]) || v;
  };
  TFT.localizeEnum = function (s) {
    if (s == null) return '未提供';
    let t = String(s);
    const aliases = [
      ['pick_rate_basis', '登场份额换算依据'], ['percent_of_boards', '棋盘占比'], ['board_share_pct', '棋盘占比'],
      ['sample_size', '样本量'], ['pick_rate', '登场份额'], ['avg_place', '平均名次'],
      ['top4_rate', '前四率'], ['win_rate', '登顶率'], ['patch_mismatch', '补丁不一致'],
      ['low_sample', '小样本'], ['single_source', '仅单源'], ['comp_games', '阵容局数'],
      ['data.count', '总对局数'], ['playRate', '场均人数'], ['top4', '前四率'],
      ['roster.star', '棋子星级'], ['dominant_trait', '主羁绊'], ['titleApi', '标题接口'],
      ['UNCLASSIFIED', '未归类'], ['carry_missing', '主C缺失'], ['board_json', '棋盘数据'],
      ['carry_item_options', '主C装备选项'], ['curated_tier', '策展梯度'], ['metrics', '指标'],
    ];
    for (const [a, b] of aliases) t = t.split(a).join(b);
    const tier = TFT.CN.tier, win = TFT.CN.window, reg = TFT.CN.region;
    t = t.replace(/\b(emerald|diamond_plus|platinum_plus|master|challenger)\b/g, m => tier[m] || m);
    t = t.replace(/\b(5d|2d|72h|24h|7d|patch)\b/g, m => win[m] || m);
    t = t.replace(/\b(kr|na|euw|eune|jp|br|tw|vn|sea|oce|ru|tr|lan|las|me|global|cn|unspecified)\b/g, m => reg[m] || m);
    t = t.replace(/\b(datatft|opgg|tactics|tftlabs|metatft|lolchess|tftacademy)\b/g, m => TFT.sourceName(m));
    t = t.replace(/\b(tier|window|region|sample|cohort|queue|patch|win|pick)\b/g,
      m => ({ tier: '段位', window: '时间窗', region: '地区', sample: '样本', cohort: '同队列', queue: '队列', patch: '补丁', win: '登顶率', pick: '登场份额' }[m]));
    t = t.replace(/\branked\b/g, '排位赛').replace(/\bnull\b/g, '未提供');
    return t;
  };

  /* 主显示中文名；原名只在 tooltip 与展开详情的一行弱化小字里出现 */
  TFT.compLabel = function (raw, nameCn) { return nameCn || raw || '未提供阵容名'; };
  TFT.compRaw = (raw, nameCn) => (raw && raw !== nameCn ? raw : '');
  TFT.compLabelPartial = function (raw, nameCn, partial) {
    let cn = nameCn || null;
    if (partial && cn) cn = cn.replace(/（部分未映射）/g, '') + '；部分未映射';
    return TFT.compLabel(raw, cn);
  };
  TFT.compLabelFor = function (variantId, raw) {
    const v = TFT.variantOf(variantId);
    return TFT.compLabel(raw, v && v.name_cn);
  };

  TFT.itemView = function (r) {
    if (!r) return null;
    const icon = r.icon ? (String(r.icon).startsWith('assets/') ? String(r.icon) : 'assets/' + String(r.icon).replace(/^\/+/, '')) : null;
    const name = r.name_cn || r.raw || '';
    const raw = r.raw || name;
    return { src: icon, name, raw, ok: !!icon, reason: icon ? null : '本地图标缺失' };
  };

  TFT.itemSlots = function (u) {
    if (Array.isArray(u.items_resolved) && u.items_resolved.length) return u.items_resolved.map(TFT.itemView);
    return (u.items || []).map(n => {
      const it = TFT.itemInfo(n);
      return { src: it.src, name: it.name, raw: n, ok: it.ok, reason: it.reason };
    });
  };

  TFT.unitInfo = function (u) {
    const e = (unitsByKey && unitsByKey.get(u.unit_key)) || (unitsByChess && unitsByChess.get(String(u.chessId))) || null;
    if (e && e.icon && e.icon_status === 'local') return { src: e.icon, name: e.name_cn || u.name, cost: u.cost != null ? u.cost : e.cost, ok: true };
    if (e && e.icon) return { src: e.icon, name: e.name_cn || u.name, cost: u.cost != null ? u.cost : e.cost, ok: e.icon_status === 'local' };
    return { src: null, name: (e && e.name_cn) || u.name || u.unit_key, cost: u.cost, ok: false };
  };

  /* 点击站位棋子 → 装备查询页对应棋子（items.js 读取 #u=<unit_key>） */
  TFT.unitItemsHref = function (u) {
    const key = u && u.unit_key;
    return key ? 'items.html#u=' + encodeURIComponent(key) : '';
  };

  TFT.itemInfo = function (name) {
    let e = itemsByName.get(name);
    if (!e && aliases[name]) e = itemsByKey.get(aliases[name]) || itemsByName.get(aliases[name]);
    if (!e && itemsByKey.has(name)) e = itemsByKey.get(name);
    const miss = unmappedItem.get(name) || null;
    if (e && e.icon && e.icon_status === 'local') return { src: e.icon, name: e.name_cn || name, ok: true, reason: null };
    return { src: null, name: (e && e.name_cn) || name, ok: false, reason: miss ? miss.reasons[0] : (e ? '本地暂无图标' : '不在 S19 装备目录') };
  };

  TFT.starsOf = u => (u.star == null ? '' : '★'.repeat(Math.max(0, Math.min(3, Number(u.star) || 0))));

  TFT.boardHTML = function (roster, positioning) {
    const list = roster || [];
    if (positioning && positioning.units && positioning.units.length) {
      return TFT.hexBoardHTML(list, positioning);
    }
    return '<div class="board">' + list.map(u => {
      const info = TFT.unitInfo(u);
      const cost = info.cost || 0;
      const stars = TFT.starsOf(u);
      const tile = info.ok
        ? '<img src="' + TFT.esc(info.src) + '" alt="' + TFT.esc(info.name) + '" width="64" height="64" loading="lazy" decoding="async" data-fb="缺图" data-fb-class="ph">'
        : '<div class="ph"><b>' + TFT.esc(info.name) + '</b><span>图标缺失</span></div>' + '<div class="miss">图标缺失</div>';
      const items = TFT.itemSlots(u).map(it => {
        const label = it.name + (it.raw && it.raw !== it.name ? '（' + it.raw + '）' : '');
        if (it.ok) return '<span class="itemico" title="' + TFT.esc(label) + '"><img src="' + TFT.esc(it.src) + '" alt="' + TFT.esc(it.name) + '" width="18" height="18" loading="lazy" decoding="async" data-fb="?" data-fb-class="itemico ph"></span>';
        return '<span class="itemtxt" title="' + TFT.esc(label + ' — ' + it.reason) + '">' + TFT.esc(it.name) + '</span>';
      }).join('');
      const tip = info.name + ' · ' + (cost ? cost + ' 费' : '费用未知') + (u.star == null ? ' · 星级未提供' : ' · ' + u.star + ' 星') + ((u.items && u.items.length) ? ' · ' + u.items.join(' / ') : '');
      const inner = '<div class="tile">' + tile + '</div>' +
        '<div class="stars">' + stars + '</div>' +
        '<div class="uname">' + TFT.esc(info.name) + '</div>' +
        '<div class="items">' + items + '</div>';
      const href = TFT.unitItemsHref(u);
      if (href) return '<a class="unit c' + cost + '" href="' + TFT.esc(href) + '" data-unit-key="' + TFT.esc(u.unit_key) + '" title="' + TFT.esc(tip + ' · 点击查看棋子装备') + '">' + inner + '</a>';
      return '<div class="unit c' + cost + '" title="' + TFT.esc(tip) + '">' + inner + '</div>';
    }).join('') + '</div>';
  };

  /* 有六边形坐标时按 A–G / 1–4 网格摆放；无坐标的变体仍按源顺序，不推断 */
  const hexOf = (u) => u && (u.hex && Number.isInteger(u.hex.row) && Number.isInteger(u.hex.col)
    ? { row: u.hex.row, col: u.hex.col }
    : (Number.isInteger(u.row) && Number.isInteger(u.col) ? { row: u.row, col: u.col } : null));
  TFT.hexBoardHTML = function (roster, positioning) {
    const rosterList = Array.isArray(roster) ? roster : [];
    const usedSlots = new Set();
    const pickUnitForPos = (p) => {
      if (!p) return null;
      if (Number.isInteger(p.slot_index) && p.slot_index >= 0 && p.slot_index < rosterList.length && !usedSlots.has(p.slot_index)) {
        const cand = rosterList[p.slot_index];
        const matches = !p.unit_key || cand.unit_key === p.unit_key ||
          (p.chessId != null && cand.chessId != null && String(p.chessId) === String(cand.chessId));
        if (matches) { usedSlots.add(p.slot_index); return cand; }
      }
      for (let i = 0; i < rosterList.length; i++) {
        if (usedSlots.has(i)) continue;
        const cand = rosterList[i];
        if ((p.unit_key && cand.unit_key === p.unit_key) ||
          (p.chessId != null && cand.chessId != null && String(p.chessId) === String(cand.chessId))) {
          usedSlots.add(i);
          return cand;
        }
      }
      return p.unit_key ? p : null;
    };
    // 历史快照中 tftlabs 以 row=0 为后排、row=3 为前排；仅对未翻转的旧 basis 做垂直镜像，避免与新 ingest 重复翻转
    const flipRow = !!(positioning && positioning.basis === 'tftlabs_board_hex');
    const map = new Map();
    for (const p of (positioning && positioning.units) || []) {
      const h = hexOf(p);
      if (h) {
        const row = flipRow && h.row >= 0 && h.row < 4 ? (3 - h.row) : h.row;
        map.set(row + ':' + h.col, { p, u: pickUnitForPos(p) });
      }
    }
    const summonMap = new Map();
    for (const s of (positioning && positioning.summons) || []) {
      const h = hexOf(s);
      if (h) {
        const row = flipRow && h.row >= 0 && h.row < 4 ? (3 - h.row) : h.row;
        summonMap.set(row + ':' + h.col, s);
      }
    }
    const COLS = 7, ROWS = 4;
    const rowsHTML = [];
    const aria = [];
    for (let r = 0; r < ROWS; r++) {
      let cells = '';
      for (let c = 0; c < COLS; c++) {
        const coord = String.fromCharCode(65 + c) + (r + 1);
        const cell = map.get(r + ':' + c);
        const p = cell ? cell.p : null;
        const u = cell ? cell.u : null;
        if (!u) {
          const sm = summonMap.get(r + ':' + c);
          if (!sm) { cells += '<div class="hcell"><span class="hc">' + coord + '</span></div>'; continue; }
          const smName = sm.name || sm.unit_key || '召唤物';
          const smStars = TFT.starsOf({ star: sm.star == null ? null : sm.star });
          const smIcon = sm.icon
            ? '<img src="' + TFT.esc(sm.icon) + '" alt="' + TFT.esc(smName) + '" width="52" height="60" loading="lazy" decoding="async" data-fb="缺图" data-fb-class="ph">'
            : '<span class="ph"><b>' + TFT.esc(smName) + '</b></span>';
          const tip = smName + ' · 召唤物 · 坐标 ' + coord;
          cells += '<div class="hcell on summon"><div class="hunit summon" data-summon-key="' + TFT.esc(sm.unit_key || '') + '" title="' + TFT.esc(tip) + '">' +
            '<span class="hc">' + coord + '</span>' + smIcon +
            (smStars ? '<span class="hs">' + smStars + '</span>' : '') +
            '<span class="hsum">召</span><span class="hn">' + TFT.esc(smName) + '</span></div></div>';
          aria.push(coord + ' ' + smName + '（召唤物）');
          continue;
        }
        const info = TFT.unitInfo(u);
        const cost = info.cost || 0;
        const stars = TFT.starsOf(u);
        const isSummon = !!(p && p.is_summon) || !!(u && u.is_summon);
        const icon = info.ok
          ? '<img src="' + TFT.esc(info.src) + '" alt="' + TFT.esc(info.name) + '" width="52" height="60" loading="lazy" decoding="async" data-fb="缺图" data-fb-class="ph">'
          : '';
        const items = TFT.itemSlots(u).map(it => it.ok
          ? '<span class="itemico" title="' + TFT.esc(it.name) + '"><img src="' + TFT.esc(it.src) + '" alt="' + TFT.esc(it.name) + '" width="12" height="12" loading="lazy" decoding="async" data-fb="?" data-fb-class="itemico ph"></span>'
          : '<span class="itemico ph" title="' + TFT.esc(it.name + ' — ' + it.reason) + '">?</span>').join('');
        const tip = info.name + (isSummon ? '（召唤物）' : '') + ' · ' + (cost ? cost + ' 费' : '费用未知') + (u.star == null ? ' · 星级未提供' : ' · ' + u.star + ' 星') + ' · 坐标 ' + coord;
        const inner = '<span class="hc">' + coord + '</span>' + icon +
          (stars ? '<span class="hs">' + stars + '</span>' : '') +
          (items ? '<span class="hi">' + items + '</span>' : '') +
          (isSummon ? '<span class="hsum">召</span>' : '') +
          '<span class="hn">' + TFT.esc(info.name) + '</span>';
        const href = TFT.unitItemsHref(u);
        cells += '<div class="hcell on' + (isSummon ? ' summon' : '') + '">' +
          (href
            ? '<a class="hunit c' + cost + (isSummon ? ' summon' : '') + '" href="' + TFT.esc(href) + '" data-unit-key="' + TFT.esc(u.unit_key) + '" title="' + TFT.esc(tip + ' · 点击查看棋子装备') + '">' + inner + '</a>'
            : '<div class="hunit c' + cost + (isSummon ? ' summon' : '') + '" title="' + TFT.esc(tip) + '">' + inner + '</div>') +
          '</div>';
        aria.push(coord + ' ' + info.name + (isSummon ? '（召唤物）' : ''));
      }
      rowsHTML.push('<div class="hrow' + (r % 2 ? ' off' : '') + '">' + cells + '</div>');
    }
    return '<div class="board hexboard" role="img" aria-label="六边形棋盘：' + TFT.esc(aria.join('，')) + '">' + rowsHTML.join('') + '</div>';
  };

  TFT.missingItemNames = function (variant) {
    const out = new Set();
    for (const u of variant.roster || []) for (const it of TFT.itemSlots(u)) {
      if (!it.ok) out.add(it.name || it.raw);
    }
    return [...out];
  };

  let augIndex = null;
  TFT.initAugments = function () {
    const a = TFT.data.augments;
    augIndex = new Map();
    if (!a) return;
    for (const f of a.by_family || []) {
      const m = new Map();
      for (const v of f.variants || []) m.set(v.variant_id, v.augments || []);
      augIndex.set(f.family_id, m);
    }
  };
  TFT.augmentsFor = function (familyId, variantId) {
    if (!augIndex) TFT.initAugments();
    const m = augIndex.get(familyId);
    const hit = m && m.get(variantId);
    if (hit && hit.length) return hit;
    const a = TFT.data.augments || {};
    const u = (a.unclassified_variants || []).find(x => x.variant_id === variantId);
    return (u && u.augments) || hit || [];
  };

  const AUG_ORDER = ['经济', '装备', '战力', '羁绊', '英雄', '特殊'];
  TFT.augmentsHTML = function (familyId, variantId, explicitList) {
    const list = explicitList || TFT.augmentsFor(familyId, variantId);
    const aug = TFT.data.augments || {};
    const tftlabsComps = (((TFT.data.manifest || {}).sources || {}).tftlabs || {}).comp_count;
    if (!list.length) {
      const cover = tftlabsComps ? '全站仅 TFT Labs 的 ' + (aug.counts ? aug.counts.comps_with_augments : '?') + '/' + tftlabsComps + ' 套有策展强化，其余源该字段为空。' : '';
      return '<div class="aug-box"><div class="aug-title">适配海克斯强化</div><span class="aug-empty" title="' + TFT.esc(cover) + '">源站暂未给出该阵容的海克斯推荐。</span></div>';
    }
    const groups = new Map();
    const seen = new Set();
    for (const a of list) {
      const dk = a.key || a.name_cn || a.name;
      if (dk && seen.has(dk)) continue;
      if (dk) seen.add(dk);
      const k = a.class || '特殊';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(a);
    }
    const order = [...AUG_ORDER.filter(k => groups.has(k)), ...[...groups.keys()].filter(k => !AUG_ORDER.includes(k))];
    const body = order.map(k => '<div class="aug-group"><span class="aug-cls">' + TFT.esc(k) + '</span>' +
      groups.get(k).map(a => '<span class="aug" title="' + TFT.esc([a.name, a.key, a.basis || 'curated'].filter(Boolean).join(' · ')) + '">' +
        TFT.esc(a.name_cn || '未映射强化') + (a.name_cn ? '' : '<span class="nz">待映射</span>') +
        (a.stage ? '<span class="st">' + TFT.esc(a.stage) + '</span>' : '') + '</span>').join('') + '</div>').join('');
    return '<div class="aug-box"><div class="aug-title">适配海克斯强化</div><div class="aug-groups">' + body + '</div></div>';
  };

  TFT.flagHTML = function (f, ctx) {
    ctx = ctx || {};
    const map = {
      single_source: ['single_source', '单平台推荐', '只有 1 个平台收录了这套阵容，综合评分直接取自该平台内排名'],
      patch_mismatch: ['patch_mismatch', '补丁不一致', '各平台补丁版本不一致（小版本可并存，仅客观提示，不扣分、不剔除），数值仍可参考'],
      low_sample: ['low_sample', '样本偏少', '对局样本不足，参考价值有限，暂未计入主榜'],
      anomaly: ['anomaly', '数据异常', '存在极低出场却极高胜率等异常波动，暂不参与排名'],
      unclassified: ['unclassified', '待归类', '暂未识别出核心主 C，单独保留原始阵容供查阅'],
      sample_unverified: ['low_sample', '样本未公开', '该平台未公开对局数，已按源站权重收录'],
      curated: ['curated', '攻略推荐', '人工精选攻略阵容（TFT Labs / LoLCHESS / TFT Academy），不含平均名次和前四率统计'],
      situational: ['situational', '情境/英雄强化', '依赖英雄强化、必需纹章等情境条件；MetaTFT 原站默认关闭「情境」筛选时会隐藏这类阵容'],
      low_pick: ['low_pick', '出场偏低', '登场份额低于 0.2%，单平台时参考价值有限，归入单独列表'],
      hero_augment: ['situational', '英雄强化专属', '依赖对应英雄强化才成立的专属阵容（MetaTFT 原站默认「情境」筛选隐藏）'],
      required_emblem: ['situational', '需要纹章', '核心装备要求特定转职纹章（MetaTFT 原站默认「情境」筛选隐藏）'],
      hidden_empty: ['low_sample', '原站默认隐藏', '该阵容在 MetaTFT 原站默认榜单中被隐藏（空数据/极低热度）'],
    };
    const x = map[f];
    if (!x) return '<span class="flag ghost">' + TFT.esc(f) + '</span>';
    let title = x[2];
    if (f === 'patch_mismatch' && ctx.patches_by_source) {
      const ps = Object.entries(ctx.patches_by_source).map(([s, p]) => TFT.sourceName(s) + ' ' + p).join(' / ');
      if (ps) title += '：' + ps;
    }
    return '<span class="flag ' + x[0] + '" title="' + TFT.esc(title) + '">' + TFT.esc(x[1]) + '</span>';
  };

  TFT.sourceName = function (s) {
    const src = ((TFT.data.sources || {}).sources || {})[s];
    const names = { datatft: 'DataTFT', tactics: 'Tactics.tools', opgg: 'OP.GG', metatft: 'MetaTFT', tftlabs: 'TFT Labs', lolchess: 'LoLCHESS', tftacademy: 'TFT Academy' };
    return (src && src.display_name) || names[s] || s;
  };
  TFT.sourceTag = function (s) {
    return '<span class="src-tag ' + TFT.esc(s) + '">' + TFT.esc(TFT.sourceName(s)) + '</span>';
  };
  /* 原站链接：OP.GG 可由 source_comp_id 直接拼出单套阵容深链；其余用数据里的 source_url */
  TFT.sourceUrlOf = function (v) {
    if (!v) return '';
    if (v.source === 'opgg' && v.source_comp_id) return 'https://op.gg/tft/meta-trends/comps/' + encodeURIComponent(v.source_comp_id);
    return v.source_url || '';
  };
  TFT.metatftSituational = function (v) {
    if (!v || v.source !== 'metatft') return false;
    if (v.is_situational === true || v.hero_augment === true) return true;
    return (v.flags || []).some(f => f === 'situational' || f === 'hero_augment' || f === 'required_emblem' || f === 'hidden_empty');
  };
  TFT.sourceLinkMeta = function (v) {
    const href = TFT.sourceUrlOf(v);
    if (!href) return null;
    if (TFT.metatftSituational(v)) {
      return {
        href: 'https://www.metatft.com/comps',
        label: 'MetaTFT 榜单（需开情境筛选）',
        shortLabel: '榜单页(需开情境)',
        title: 'MetaTFT 原站默认关闭「情境」筛选，该类英雄强化/必需纹章阵容在默认榜隐藏，hash 直链无法定位，已降级为榜单页链接',
        note: '情境/英雄强化专属：MetaTFT 原站默认榜不展示，打开后需开启「Situational（情境）」筛选查看。',
      };
    }
    if (v.source === 'tactics') {
      return { href, label: '原站阵容榜', shortLabel: '原站榜单', title: 'Tactics.tools 原站未提供单套阵容独立详情页，此链接打开团队阵容榜单页', note: 'Tactics.tools 原站无单套详情深链；页面仅提供榜单与复制阵容码。' };
    }
    if (v.source === 'tftlabs' && /^https:\/\/www\.tftlabs\.cc\/en\/?$/.test(href)) {
      return { href, label: 'TFT Labs 榜单', shortLabel: '原站榜单', title: '该套阵容在原站当前未发布独立详情页（或属于 +/C 未发布组），降级为 TFT Labs 榜单页', note: '' };
    }
    return { href, label: '原站详情', shortLabel: '原站', title: '', note: '' };
  };

  TFT.fmtTime = function (iso) {
    if (!iso) return '未提供';
    const m = String(iso).match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
    return m ? m[1] + ' ' + m[2] : iso;
  };

  TFT.codeOrderNote = function () {
    const cs = ((TFT.data.manifest || {}).caveats) || [];
    return cs.find(x => x.indexOf('阵容码按棋子顺序') >= 0 || (x.indexOf('阵容码') >= 0 && x.indexOf('顺序') >= 0)) ||
      '阵容码按棋子顺序编码；同一阵容在不同来源的码可能不同；仅含棋子，不含装备/星级/站位。';
  };
  TFT.renderCodeNote = function () {};

  TFT.codeValid = function (code) {
    return typeof code === 'string' && code.length === 40 && code.indexOf('02') === 0 && code.slice(-8) === 'TFTSet19';
  };

  TFT.codeRowHTML = function (v, compact) {
    if (!v) return '<div class="code-row"><button class="copy-code" disabled title="未找到该变体">复制阵容码</button><span class="copy-note">阵容码不可用</span></div>';
    const code = v.team_code;
    const dupNote = v.team_code_note || (v.has_duplicate_units ? '该阵容含同名重复棋子（如好事成双），导入码已自动去重以兼容游戏粘贴' : '');
    if (TFT.codeValid(code)) {
      const btnTitle = '仅含英雄名单（不含装备/星级/站位），同阵容不同平台代码可能不同' + (dupNote ? '；' + dupNote : '');
      return '<div class="code-row' + (compact ? ' compact' : '') + '">' +
        '<button class="copy-code" data-copy-code="' + TFT.esc(code) + '" title="' + TFT.esc(btnTitle) + '">复制阵容码</button>' +
        (compact ? '' : '<code class="team-code" title="长按/选中可手动复制">' + TFT.esc(code) + '</code>') +
        (dupNote ? '<span class="copy-note dup-note" title="' + TFT.esc(dupNote) + '">' + TFT.esc(dupNote) + '</span>' : '') +
        '</div>';
    }
    let note = v.team_code_note || (code ? '阵容码格式异常（需 40 位、02 开头、TFTSet19 结尾）' : (v.team_code_basis === 'unavailable' ? '源未提供阵容码' : '阵容码未生成'));
    return '<div class="code-row' + (compact ? ' compact' : '') + '"><button class="copy-code" disabled title="' + TFT.esc(note) + '" aria-label="' + TFT.esc('复制阵容码不可用：' + note) + '">复制阵容码</button>' + (compact ? '' : '<span class="copy-note">' + TFT.esc(note) + '</span>') + '</div>';
  };

  TFT.codeRowForSide = function (x) {
    if (!x) return '';
    const v = TFT.variantForSide(x);
    return v ? TFT.codeRowHTML(v, true) : '';
  };

  TFT.copyText = async function (text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return { ok: true, via: 'clipboard' };
      }
    } catch (e) { /* 非安全上下文/权限拒绝，走回退 */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return { ok: ok, via: 'execCommand' };
  };

  document.addEventListener('click', async function (e) {
    const btn = e.target.closest ? e.target.closest('button[data-copy-code]') : null;
    if (!btn || btn.disabled) return;
    const code = btn.getAttribute('data-copy-code');
    if (!TFT.codeValid(code)) return;
    const row = btn.closest('.code-row') || btn.parentElement;
    let st = row.querySelector('.copy-status');
    if (!st) { st = document.createElement('span'); st.className = 'copy-status'; row.appendChild(st); }
    btn.disabled = true;
    const r = await TFT.copyText(code);
    btn.disabled = false;
    btn.textContent = r.ok ? '已复制' : '复制失败';
    st.className = 'copy-status' + (r.ok ? ' ok' : '');
    st.textContent = r.ok ? (r.via === 'execCommand' ? '（兼容模式）' : '') : '请手动选中阵容码复制';
    if (btn._copyTimer) clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(function () {
      btn.textContent = '复制阵容码';
      st.textContent = '';
      st.className = 'copy-status';
    }, r.ok ? 1600 : 2400);
  });

  TFT.renderFooter = function (extraHTML) {
    const el = document.getElementById('foot-meta');
    if (!el) return;
    const man = TFT.data.manifest || {};
    const srcs = (TFT.data.sources || {}).sources || man.sources || {};
    const order = ['datatft', 'tactics', 'opgg', 'metatft', 'tftlabs', 'lolchess', 'tftacademy'];
    const vers = order.filter(s => srcs[s]).map(s => TFT.sourceName(s) + ' ' + (srcs[s].patch || '版本未提供')).join(' · ');
    const cal = order.filter(s => srcs[s]).map(s => {
      const x = srcs[s];
      return TFT.sourceName(s) + '：' + [
        x.region ? TFT.cn('region', x.region) : '地区未提供',
        x.tier ? TFT.cn('tier', x.tier) : '段位未提供',
        x.window ? TFT.cn('window', x.window) : '时间窗未提供',
        x.queue ? TFT.cn('queue', x.queue) : '队列未提供',
        '赛季 ' + (x.set == null ? '未提供' : x.set)
      ].join(' / ');
    }).join('；');
    const entries = TFT.data.sources
      ? order.filter(s => srcs[s]).map(s => TFT.sourceName(s) + ' ' + String(srcs[s].entry_url || '').replace(/^https?:\/\//, '')).join(' · ')
      : '逐源入口与端点见数据源页（首屏不加载 sources.json，按需查看）';
    el.innerHTML =
      '<div><b>数据来源</b>：DataTFT（国服）、Tactics.tools、OP.GG、MetaTFT（统计平台）与 TFT Labs、LoLCHESS、TFT Academy（攻略精选）。各平台详情与口径说明见 <a href="sources.html">数据说明</a>。</div>' +
      '<div><b>更新频率</b>：每日 12:00（北京时间）自动拉取 <b>' + TFT.esc(vers) + '</b>；生成于 ' + TFT.esc(TFT.fmtTime(man.generated_at)) + '。</div>' +
      '<div><b>统计环境</b>：' + TFT.esc(cal) + '。</div>' +
      '<div><b>样本说明</b>：OP.GG、Tactics.tools 与 MetaTFT 公开具体对局样本数；DataTFT 与 TFT Labs、LoLCHESS、TFT Academy 等攻略精选来源不公开每套阵容样本数，页面标注「不公开」，绝不编造估算。</div>' +
      '<div><b>原创声明</b>：本站仅引用各平台公开的阵容棋子、装备与胜率等结构化数据并独立分析，不搬运任何网站的攻略正文；机制条件如需引用会单独署名来源。</div>' +
      (extraHTML || '');
  };

  TFT.fatal = function (err) {
    if (document.getElementById('fatal-box')) return;
    const box = document.createElement('div');
    box.id = 'fatal-box';
    box.className = 'fatal';
    const isFile = location.protocol === 'file:';
    box.innerHTML = '<h2>数据没有加载成功</h2>' +
      '<p>页面需要读取同源的 <code>data/*.json</code>。' + (isFile
        ? '当前是用 <code>file://</code> 直接打开的，浏览器会拦截本地 JSON 读取。请用本地静态服务器打开：'
        : '请检查静态服务器是否运行，以及 <code>www/data/</code> 是否完整。') + '</p>' +
      '<p>在本站根目录（<code>www/</code>，即包含 <code>index.html</code> 与 <code>data/</code> 的那层）打开终端，执行 <code>python -m http.server 8795</code>（端口可换），然后访问 <code>http://localhost:8795/index.html</code>；或直接双击 <code>assets/start-local.cmd</code>。</p>' +
      '<p>Windows 也可以直接双击 <code>assets/start-local.cmd</code>（会启动服务器并打开浏览器）。</p>' +
      '<p class="small">错误：' + TFT.esc(err && err.message ? err.message : err) + '</p>';
    document.body.prepend(box);
  };

  /* ---------- 主题 / 顶栏弹层 / 图片回退 ---------- */
  TFT.themeGet = function () {
    try { return localStorage.getItem('tft-theme') === 'light' ? 'light' : 'dark'; } catch (e) { return 'dark'; }
  };
  TFT.themeSet = function (t) {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('tft-theme', t); } catch (e) {}
    const btn = document.getElementById('theme-btn');
    if (btn) {
      btn.textContent = t === 'dark' ? '浅色' : '深色';
      btn.setAttribute('aria-label', t === 'dark' ? '切换到浅色主题' : '切换到深色主题');
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#0B101B' : '#F6F7FB');
  };

  TFT.initPageGuideBars = function () {
    const bars = document.querySelectorAll('.page-guide-bar');
    bars.forEach(bar => {
      if (bar.dataset.pgbBound) return;
      bar.dataset.pgbBound = '1';
      const btn = bar.querySelector('.pgb-toggle');
      const detail = bar.querySelector('.pgb-detail');
      if (!btn || !detail) return;
      const setOpen = open => {
        btn.setAttribute('aria-expanded', String(open));
        detail.hidden = !open;
        const lbl = btn.querySelector('.pgb-toggle-txt');
        if (lbl) lbl.textContent = open ? '收起' : '说明';
      };
      const defaultDesktopOpen = bar.getAttribute('data-pgb-desktop-open') === 'true';
      setOpen(defaultDesktopOpen && window.innerWidth > 768);
      btn.addEventListener('click', () => setOpen(detail.hidden));
    });
  };

  TFT.mountChrome = function () {
    const btn = document.getElementById('theme-btn');
    if (btn) btn.addEventListener('click', () => TFT.themeSet(TFT.themeGet() === 'dark' ? 'light' : 'dark'));
    TFT.themeSet(TFT.themeGet());
    TFT.initPageGuideBars();
    const box = document.getElementById('src-ver');
    const toggle = document.getElementById('src-ver-toggle');
    if (box && toggle) {
      box.classList.add('closed');
      toggle.setAttribute('aria-expanded', 'false');
      toggle.addEventListener('click', e => {
        e.stopPropagation();
        const open = box.classList.contains('closed');
        box.classList.toggle('closed', !open);
        toggle.setAttribute('aria-expanded', String(open));
      });
      document.addEventListener('click', e => {
        if (!box.classList.contains('closed') && !box.contains(e.target)) {
          box.classList.add('closed');
          toggle.setAttribute('aria-expanded', 'false');
        }
      });
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !box.classList.contains('closed')) {
          box.classList.add('closed');
          toggle.setAttribute('aria-expanded', 'false');
        }
      });
    }
  };
  document.addEventListener('DOMContentLoaded', TFT.mountChrome);

  /* 图片加载失败时优雅回退为占位块（data-fb="占位文案"） */
  document.addEventListener('error', function (e) {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.hasAttribute('data-fb')) return;
    const ph = document.createElement('span');
    ph.className = img.getAttribute('data-fb-class') || 'ph';
    ph.textContent = img.getAttribute('data-fb') || '缺图';
    ph.title = img.alt || '';
    img.replaceWith(ph);
  }, true);

  TFT.tierOf = function (score) {
    const s = Number(score);
    if (s >= 80) return 'S';
    if (s >= 60) return 'A';
    if (s >= 40) return 'B';
    if (s >= 20) return 'C';
    return 'D';
  };
  TFT.portrait = function (chessId, cost, name, cls) {
    return '<img class="' + (cls || '') + ' c' + (cost || 0) + '" src="assets/images/heros/default/' + TFT.esc(chessId) + '.jpg" alt="' + TFT.esc(name) +
      '" loading="lazy" decoding="async" data-fb="' + TFT.esc(String(name || '').slice(0, 2)) + '" data-fb-class="ph">';
  };
  TFT.equipIcon = function (itemId, name, cls) {
    return '<img class="' + (cls || '') + '" src="assets/images/equips/' + TFT.esc(itemId) + '.png" alt="' + TFT.esc(name) +
      '" loading="lazy" decoding="async" data-fb="?" data-fb-class="ph">';
  };

  TFT.boot = function (names, fn) {
    document.addEventListener('DOMContentLoaded', async () => {
      try {
        await TFT.load(names);
        fn(TFT.data);
      } catch (e) { /* fatal 已显示 */ }
    });
  };
})();