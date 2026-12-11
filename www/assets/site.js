/* 共享运行时：数据加载、格式化、图标解析、棋盘与徽章渲染。零外部依赖。 */
(function () {
  const TFT = (window.TFT = {});
  TFT.data = {};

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
    const r = await fetch('data/' + name + '.json', { cache: 'no-cache' });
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
  TFT.metricShort = { avg_place: 'avg_place', top4_rate: 'top4_rate', win_rate: 'win_rate', pick_rate: 'pick_rate' };
  TFT.metricText = function (k, v) {
    if (v == null) return '未提供';
    if (k === 'avg_place') return TFT.num(v, 2);
    return TFT.pct(v, 1);
  };
  TFT.deltaUnit = k => (k === 'avg_place' ? '名' : '个百分点');

  TFT.compLabel = function (raw, nameCn) {
    if (!raw && !nameCn) return '未提供阵容名';
    if (!nameCn || nameCn === raw) return raw || nameCn;
    return raw + '（' + nameCn + '）';
  };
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

  TFT.itemInfo = function (name) {
    let e = itemsByName.get(name);
    if (!e && aliases[name]) e = itemsByKey.get(aliases[name]) || itemsByName.get(aliases[name]);
    if (!e && itemsByKey.has(name)) e = itemsByKey.get(name);
    const miss = unmappedItem.get(name) || null;
    if (e && e.icon && e.icon_status === 'local') return { src: e.icon, name: e.name_cn || name, ok: true, reason: null };
    return { src: null, name: (e && e.name_cn) || name, ok: false, reason: miss ? miss.reasons[0] : (e ? '本地暂无图标' : '不在 S19 装备目录') };
  };

  TFT.boardHTML = function (roster) {
    return '<div class="board">' + (roster || []).map(u => {
      const info = TFT.unitInfo(u);
      const cost = info.cost || 0;
      const stars = u.star == null ? '' : '★'.repeat(Math.max(0, Math.min(3, Number(u.star) || 0)));
      const tile = info.ok
        ? '<img src="' + TFT.esc(info.src) + '" alt="' + TFT.esc(info.name) + '" width="64" height="64" loading="lazy" decoding="async">'
        : '<div class="ph"><b>' + TFT.esc(info.name) + '</b><span>图标缺失</span></div>' + '<div class="miss">图标缺失</div>';
      const items = TFT.itemSlots(u).map(it => {
        const label = it.name + (it.raw && it.raw !== it.name ? '（' + it.raw + '）' : '');
        if (it.ok) return '<span class="itemico" title="' + TFT.esc(label) + '"><img src="' + TFT.esc(it.src) + '" alt="' + TFT.esc(it.name) + '" width="18" height="18" loading="lazy" decoding="async"></span>';
        return '<span class="itemtxt" title="' + TFT.esc(label + ' — ' + it.reason) + '">' + TFT.esc(it.name) + '</span>';
      }).join('');
      const tip = info.name + ' · ' + (cost ? cost + ' 费' : '费用未知') + (u.star == null ? ' · 星级未提供' : ' · ' + u.star + ' 星') + ((u.items && u.items.length) ? ' · ' + u.items.join(' / ') : '');
      return '<div class="unit c' + cost + '" title="' + TFT.esc(tip) + '">' +
        '<div class="tile">' + tile + '</div>' +
        '<div class="stars">' + stars + '</div>' +
        '<div class="uname">' + TFT.esc(info.name) + '</div>' +
        '<div class="items">' + items + '</div>' +
        '</div>';
    }).join('') + '</div>';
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
      return '<div class="aug-box"><div class="aug-title">适配强化</div><span class="aug-empty">该变体无强化条目（源未提供）。' +
        (tftlabsComps ? '全站仅 tftlabs 的 ' + (aug.counts ? aug.counts.comps_with_augments : '?') + '/' + tftlabsComps + ' 套有策展强化；tactics / opgg 的强化字段为空。' : '') +
        '</span></div>';
    }
    const groups = new Map();
    for (const a of list) {
      const k = a.class || '特殊';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(a);
    }
    const order = [...AUG_ORDER.filter(k => groups.has(k)), ...[...groups.keys()].filter(k => !AUG_ORDER.includes(k))];
    const body = order.map(k => '<div class="aug-group"><span class="aug-cls">' + TFT.esc(k) + '</span>' +
      groups.get(k).map(a => '<span class="aug" title="' + TFT.esc(a.basis || 'curated') + '">' +
        TFT.esc(a.name_cn || a.name) + (a.name_cn ? '' : '<span class="nz">中文名未映射</span>') +
        (a.stage ? '<span class="st">' + TFT.esc(a.stage) + '</span>' : '') + '</span>').join('') + '</div>').join('');
    return '<div class="aug-box"><div class="aug-title">适配强化 <span class="small">只说明适合哪些强化，不做胜率排名</span></div><div class="aug-groups">' + body + '</div></div>';
  };

  TFT.flagHTML = function (f, ctx) {
    ctx = ctx || {};
    const map = {
      single_source: ['single_source', '仅 1 源 · 无共识', '该家族只有 1 个源覆盖，共识分只是该源百分位'],
      patch_mismatch: ['patch_mismatch', 'patch 不同', '同 patch_family 但补丁号不同，按规则放行并标注'],
      low_sample: ['low_sample', '小样本', 'sample_size 低于闸门阈值（或采用源内代理），默认不进入榜单'],
      anomaly: ['anomaly', '异常值', '命中源内异常规则（如出场极低但名次极好），不参与排名'],
      unclassified: ['unclassified', '未分类', '无法确定主 C 或对不上任何家族，单独成桶展示'],
      sample_unverified: ['low_sample', '样本未核验', '样本量不公开且无代理阈值，不臆造低样本结论'],
      curated: ['curated', '策展', 'tftlabs 人工梯度，无统计率值'],
    };
    const x = map[f];
    if (!x) return '<span class="flag ghost">' + TFT.esc(f) + '</span>';
    let text = x[1];
    if (f === 'patch_mismatch' && ctx.patches_by_source) {
      const ps = Object.entries(ctx.patches_by_source).map(([s, p]) => s + ' ' + p).join(' / ');
      if (ps) text += '：' + ps;
    }
    return '<span class="flag ' + x[0] + '" title="' + TFT.esc(x[2]) + '">' + TFT.esc(text) + '</span>';
  };

  TFT.sourceName = function (s) {
    const src = ((TFT.data.sources || {}).sources || {})[s];
    const names = { datatft: 'DataTFT', tactics: 'Tactics.tools', opgg: 'OP.GG', tftlabs: 'TFT Labs' };
    return (src && src.display_name) || names[s] || s;
  };
  TFT.sourceTag = function (s) {
    return '<span class="src-tag ' + TFT.esc(s) + '">' + TFT.esc(TFT.sourceName(s)) + '</span>';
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
  TFT.renderCodeNote = function (id) {
    const el = document.getElementById(id);
    if (el) el.textContent = '阵容码说明：' + TFT.codeOrderNote();
  };

  TFT.codeValid = function (code) {
    return typeof code === 'string' && code.length === 40 && code.indexOf('02') === 0 && code.slice(-8) === 'TFTSet19';
  };

  TFT.codeRowHTML = function (v, compact) {
    if (!v) return '<div class="code-row"><button class="copy-code" disabled title="未找到该变体">复制阵容码</button><span class="copy-note">阵容码不可用</span></div>';
    const code = v.team_code;
    if (TFT.codeValid(code)) {
      return '<div class="code-row' + (compact ? ' compact' : '') + '">' +
        '<button class="copy-code" data-copy-code="' + TFT.esc(code) + '" title="码按棋子顺序编码，同阵容不同来源的码可能不同；仅含棋子，不含装备/星级/站位">复制阵容码</button>' +
        (compact ? '' : '<code class="team-code" title="长按/选中可手动复制">' + TFT.esc(code) + '</code>') +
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
    const order = ['datatft', 'tactics', 'opgg', 'tftlabs'];
    const snaps = order.filter(s => srcs[s]).map(s => TFT.sourceName(s) + ' ' + TFT.fmtTime(srcs[s].snapshot_at)).join(' · ');
    const cal = order.filter(s => srcs[s]).map(s => {
      const x = srcs[s];
      return TFT.sourceName(s) + '：' + [x.region || '未提供', x.tier || '未提供', x.window || '未提供', x.queue || '未提供', 'set ' + (x.set == null ? '未提供' : x.set)].join(' / ');
    }).join('；');
    const entries = TFT.data.sources
      ? order.filter(s => srcs[s]).map(s => TFT.sourceName(s) + ' ' + String(srcs[s].entry_url || '').replace(/^https?:\/\//, '')).join(' · ')
      : '逐源入口与端点见数据源页（首屏不加载 sources.json，按需查看）';
    el.innerHTML =
      '<div><b>数据源</b>：DataTFT（国服）、Tactics.tools、OP.GG、TFT Labs（策展源）。逐源端点、抓取方式与样本可得性见 <a href="sources.html">数据源页</a>。</div>' +
      '<div><b>接口/页面</b>：' + TFT.esc(entries) + '。</div>' +
      '<div><b>快照</b>：' + TFT.esc(snaps) + '。构建时间 ' + TFT.esc(TFT.fmtTime(man.generated_at)) + '。</div>' +
      '<div><b>口径</b>：' + TFT.esc(cal) + '。</div>' +
      '<div><b>样本量</b>：DataTFT 与 TFT Labs 不公开 sample_size，页面显示「不公开」，不做估算；OP.GG 与 Tactics 显示源内样本。</div>' +
      '<div><b>未收录原文</b>：本页只使用结构化字段与数值，并做自己的归纳；不抄录、不复述任何源站的攻略行文。机制规则文本（如棋子解锁条件）如需引用会单独署名来源。</div>' +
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
      '<p>在本站根目录（<code>www/</code>，即包含 <code>index.html</code> 与 <code>data/</code> 的那层）打开终端，执行 <code>python -m http.server 8787</code>（端口可换），然后访问 <code>http://localhost:8787/meta.html</code>；或直接双击 <code>assets/start-local.cmd</code>。</p>' +
      '<p>Windows 也可以直接双击 <code>assets/start-local.cmd</code>（会启动服务器并打开浏览器）。</p>' +
      '<p class="small">错误：' + TFT.esc(err && err.message ? err.message : err) + '</p>';
    document.body.prepend(box);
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