/* 版本更新页（patches.html）：跨版本搜索 + 时间线浏览。零外部依赖，数据来自 data/patch-notes.json。 */
(function () {
  const el = (id) => document.getElementById(id);
  const E = window.TFT.esc;

  const SRC_ORDER = ['datatft', 'tactics', 'opgg', 'metatft', 'tftlabs', 'lolchess', 'tftacademy'];
  const FILTERS = [
    { k: 'all', label: '全部' },
    { k: 'hotfix', label: '仅看热修小补丁' },
    { k: 'cat:羁绊', label: '羁绊' },
    { k: 'cat:弈子', label: '弈子' },
    { k: 'cat:装备', label: '装备' },
    { k: 'cat:强化符文', label: '海克斯' },
    { k: 'cat:BUG修复', label: 'BUG修复' },
  ];
  const CAT_DISPLAY = { '强化符文': '海克斯', '开场奇遇': '开场奇遇', '双人作战': '双人作战' };
  const S = { q: '', hotfixOnly: false, category: null, selected: null, qinfo: null };

  let VERSIONS = [];
  let ALIASES = {};
  let PN = null;

  function unique(arr) {
    const out = [], seen = new Set();
    for (const x of arr) { const k = String(x); if (!k || seen.has(k)) continue; seen.add(k); out.push(k); }
    return out;
  }
  function safeUrl(u) { const s = String(u || ''); return /^https?:\/\//i.test(s) ? s : ''; }
  function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function displayCategory(cat) { return CAT_DISPLAY[cat] || cat || '其他'; }
  function catMatch(cat) {
    if (!S.category) return true;
    if (S.category === '强化符文') return cat === '强化符文' || cat === '海克斯';
    return cat === S.category;
  }
  function countEntries(node) {
    if (node && Number.isFinite(node.entry_count)) return node.entry_count;
    return ((node && node.sections) || []).reduce((n, s) => n + ((s.entries || []).length), 0);
  }
  function displayTitle(node) {
    let t = String(node.title || '');
    if (t.startsWith(node.patch)) t = t.slice(node.patch.length).replace(/^[\s·\-—]+/, '');
    return t || node.title || node.patch;
  }
  function shortType(sec) {
    const t = String(sec.type || '');
    if (!t || t === sec.category || t === '热修平衡') return '';
    if (t.length > 14) return '';
    return t;
  }

  /* ---------- 查询解析与高亮 ---------- */
  function buildQuery(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (!text) return null;
    const tokensRaw = text.split(/\s+/).filter(Boolean);
    const wholeTarget = ALIASES[text.toLowerCase()] || null;
    let tokens, groups, expansions = [];
    if (wholeTarget && wholeTarget.toLowerCase() !== text.toLowerCase() && tokensRaw.length > 1) {
      tokens = [text];
      groups = [[text.toLowerCase(), wholeTarget.toLowerCase()]];
      expansions.push({ from: text, to: wholeTarget });
    } else {
      tokens = tokensRaw;
      groups = tokens.map((tok) => {
        const v = [tok];
        const target = ALIASES[tok.toLowerCase()];
        if (target) {
          v.push(target);
          if (target.toLowerCase() !== tok.toLowerCase()) expansions.push({ from: tok, to: target });
        }
        return unique(v.map((x) => x.toLowerCase()));
      });
    }
    const highlightTerms = unique(groups.flat()).filter(Boolean);
    return { raw: text, tokens, groups, highlightTerms, expansions };
  }
  function highlight(text, qinfo) {
    const raw = String(text == null ? '' : text);
    if (!qinfo || !qinfo.highlightTerms.length) return E(raw);
    const terms = qinfo.highlightTerms.slice().sort((a, b) => b.length - a.length);
    let re;
    try { re = new RegExp(terms.map(escapeRe).join('|'), 'gi'); } catch (e) { return E(raw); }
    let out = '', last = 0, m, guard = 0;
    while ((m = re.exec(raw)) && guard++ < 10000) {
      if (!m[0]) { re.lastIndex++; continue; }
      if (m.index > last) out += E(raw.slice(last, m.index));
      out += '<mark class="pn-hl">' + E(m[0]) + '</mark>';
      last = m.index + m[0].length;
    }
    out += E(raw.slice(last));
    return out;
  }
  function entryHaystack(entry, sec) {
    const parts = [entry.subject || '', entry.dev_note || ''];
    for (const c of entry.changes || []) parts.push(c.text || '');
    if (sec) parts.push(sec.category || '', sec.type || '');
    return parts.join(' ').toLowerCase();
  }
  function entryMatches(entry, sec, qinfo) {
    if (!qinfo) return true;
    const hay = entryHaystack(entry, sec);
    return qinfo.groups.every((g) => g.some((v) => hay.includes(v)));
  }

  /* ---------- 图标与变更渲染 ---------- */
  function subjectIconHTML(entry) {
    const meta = entry && entry.subject_meta;
    const name = (entry && entry.subject) || '通用';
    let inner = '';
    let labelled = false;
    if (meta && meta.kind === 'unit' && meta.chessId != null) {
      inner = TFT.portrait(meta.chessId, meta.cost, name, 'pn-ico pn-ico-crop');
      labelled = true;
    } else if (meta && meta.kind === 'item' && meta.equipId != null) {
      inner = TFT.equipIcon(meta.equipId, name, 'pn-ico');
      labelled = true;
    } else if (meta && meta.kind === 'trait' && meta.key) {
      const url = 'assets/images/traits/' + E(meta.key) + '.svg';
      inner = '<span class="pn-mask" role="img" aria-label="' + E(name) + '" style="-webkit-mask-image:url(\'' + url + '\');mask-image:url(\'' + url + '\');"></span>';
      labelled = true;
    } else if (meta && meta.kind === 'augment' && meta.img) {
      inner = '<img class="pn-ico" src="assets/images/hex2/' + E(meta.img) + '.png" alt="' + E(name) + '" loading="lazy" decoding="async" data-fb="' + E(name.slice(0, 1) || '?') + '" data-fb-class="pn-ico-ph">';
      labelled = true;
    } else {
      inner = '<span class="pn-ico-ph" aria-hidden="true">' + E((name || '·').slice(0, 1)) + '</span>';
    }
    return '<span class="pn-ico-box"' + (labelled ? '' : ' aria-hidden="true"') + '>' + inner + '</span>';
  }
  function changeHTML(change, qinfo) {
    const text = String(change && change.text || '');
    const dir = E((change && change.direction) || 'neutral');
    if (!text.includes('→')) {
      return '<li class="pn-change" data-dir="' + dir + '"><span class="pn-change-text">' + highlight(text, qinfo) + '</span></li>';
    }
    const parts = text.split('→');
    const html = parts.map((p, i) => {
      const t = p.trim();
      const cls = i === 0 ? 'pn-old' : 'pn-new';
      const seg = '<span class="pn-val ' + cls + '">' + highlight(t, qinfo) + '</span>';
      return (i > 0 ? '<span class="pn-arrow" aria-hidden="true">→</span>' : '') + seg;
    }).join('');
    return '<li class="pn-change pn-change-arrow" data-dir="' + dir + '"><span class="pn-change-text">' + html + '</span></li>';
  }
  function entryMetaTagsHTML(node, sec, isResult) {
    const tags = [];
    if (isResult) {
      tags.push('<span class="pn-badge ' + (node.is_hotfix ? 'hf' : 'major') + ' sm">' + E(node.patch) + (node.is_hotfix ? ' 热修' : ' 大版本') + '</span>');
    }
    tags.push('<span class="pn-cat-tag">' + E(displayCategory(sec.category)) + '</span>');
    const st = shortType(sec);
    if (st) tags.push('<span class="pn-type-tag">' + E(st) + '</span>');
    if (node.source === 'riot_en' && isResult) tags.push('<span class="pn-badge riot sm">来自 Riot 官方英文热修</span>');
    return tags.join('');
  }
  function entryCardHTML(node, sec, entry, qinfo, isResult) {
    const generic = !entry.subject || entry.subject === '通用';
    const dev = entry.dev_note ? '<p class="pn-devnote">' + highlight(entry.dev_note, qinfo) + '</p>' : '';
    const changes = (entry.changes || []).map((c) => changeHTML(c, qinfo)).join('');
    const links = isResult ? '<div class="pn-entry-links">' + linksHTML(node) + '</div>' : '';
    return '<article class="pn-entry' + (isResult ? ' pn-result-entry' : '') + '">' +
      '<div class="pn-entry-head">' + subjectIconHTML(entry) +
      '<div class="pn-entry-title"><span class="pn-entry-subject' + (generic ? ' is-generic' : '') + '">' + highlight(entry.subject || '通用', qinfo) + '</span>' +
      '<div class="pn-entry-meta">' + entryMetaTagsHTML(node, sec, isResult) + '</div></div></div>' +
      dev + (changes ? '<ul class="pn-changes">' + changes + '</ul>' : '') + links + '</article>';
  }
  function linksHTML(node) {
    const parts = [];
    parts.push('<button type="button" class="pn-linkbtn" data-open="' + E(node.patch) + '">查看该版本完整公告</button>');
    const src = safeUrl(node.source_url);
    if (src) parts.push('<a href="' + E(src) + '" target="_blank" rel="noopener">官方原文</a>');
    for (const cr of node.cross_refs || []) {
      const u = safeUrl(cr.url);
      if (u && u !== src) parts.push('<a href="' + E(u) + '" target="_blank" rel="noopener">' + E(cr.label || 'Riot 英文原帖') + '</a>');
    }
    return parts.join('');
  }
  function versionBadgeHTML(node, sm) {
    return '<span class="pn-badge ' + (node.is_hotfix ? 'hf' : 'major') + (sm ? ' sm' : '') + '">' + (node.is_hotfix ? '热修' : '大版本') + '</span>';
  }

  /* ---------- 搜索结果 ---------- */
  function collectSearch(qinfo) {
    const groups = [];
    let total = 0, hitHotfix = 0;
    for (const node of VERSIONS) {
      if (S.hotfixOnly && !node.is_hotfix) continue;
      const matched = [];
      for (const sec of node.sections || []) {
        if (!catMatch(sec.category)) continue;
        for (const entry of sec.entries || []) {
          if (entryMatches(entry, sec, qinfo)) matched.push({ sec, entry });
        }
      }
      if (matched.length) {
        groups.push({ node, matched });
        total += matched.length;
        if (node.is_hotfix) hitHotfix++;
      }
    }
    return { groups, total, versions: groups.length, hotfix: hitHotfix };
  }

  function renderSearch(qinfo) {
    const res = collectSearch(qinfo);
    const summaryEl = el('pn-res-summary');
    const chipsEl = el('pn-res-chips');
    const listEl = el('pn-res-list');
    if (summaryEl) {
      summaryEl.innerHTML = '共在 <b>' + res.versions + '</b> 个版本（含 <b>' + res.hotfix + '</b> 次热修）中找到 <b>' + res.total + '</b> 条与“<span class="pn-res-kw">' + E(qinfo.raw) + '</span>”相关的改动';
    }
    const aliasEl = el('pn-res-alias');
    if (aliasEl) {
      if (qinfo.expansions && qinfo.expansions.length) {
        const seen = new Set();
        const rows = [];
        for (const x of qinfo.expansions) {
          const k = x.from + '→' + x.to;
          if (seen.has(k)) continue;
          seen.add(k);
          rows.push('<b>' + E(x.from) + '</b> → <b>' + E(x.to) + '</b>');
        }
        aliasEl.innerHTML = '已按别名 / 英文名映射检索：' + rows.join('、');
        aliasEl.hidden = false;
      } else {
        aliasEl.innerHTML = '';
        aliasEl.hidden = true;
      }
    }
    if (chipsEl) {
      chipsEl.innerHTML = res.groups.map((g) =>
        '<a class="pn-hit-chip" href="#pn-res-' + E(g.node.patch) + '" data-jump="pn-res-' + E(g.node.patch) + '">' +
        '<span>' + E(g.node.patch) + '</span> <span>(' + g.matched.length + '条)</span>' +
        (g.node.is_hotfix ? ' <span class="pn-chip-badge">热修</span>' : '') +
        '</a>').join('');
    }
    if (listEl) {
      if (!res.groups.length) {
        const hint = S.hotfixOnly || S.category ? '当前筛选条件下没有匹配改动，可点击「全部」放宽筛选。' : '没有找到相关改动，试试更短的关键词或常见别名（如「酒桶」「羊刀」）。';
        listEl.innerHTML = '<div class="pn-empty">未找到与“' + E(qinfo.raw) + '”相关的改动。<br>' + E(hint) + '</div>';
        return;
      }
      listEl.innerHTML = res.groups.map((g) => {
        const node = g.node;
        return '<section class="pn-res-group" id="pn-res-' + E(node.patch) + '" data-patch="' + E(node.patch) + '">' +
          '<header class="pn-res-group-head"><div class="pn-res-group-title">' +
          versionBadgeHTML(node, false) +
          '<span class="pn-res-group-patch">' + E(node.patch) + '</span>' +
          '<span class="pn-res-date">' + E(node.published_at || '') + '</span>' +
          '<span class="pn-res-title">' + E(displayTitle(node)) + '</span>' +
          '</div></header>' +
          '<div class="pn-res-entries">' + g.matched.map(({ sec, entry }) => entryCardHTML(node, sec, entry, qinfo, true)).join('') + '</div>' +
          '</section>';
      }).join('');
    }
  }

  /* ---------- 浏览视图：时间线 + 完整版本 ---------- */
  function renderTimeline(visible) {
    const countEl = el('pn-tl-count');
    if (countEl) countEl.textContent = visible.length + ' 个版本';
    const listEl = el('pn-tl-list');
    if (!listEl) return;
    if (!visible.length) {
      listEl.innerHTML = '<div class="pn-tl-empty">当前筛选下没有版本</div>';
      return;
    }
    listEl.innerHTML = visible.map((n) =>
      '<button type="button" role="listitem" class="pn-tl-item' + (n.is_hotfix ? ' is-hotfix' : '') + (n.patch === S.selected ? ' active' : '') + '" data-version="' + E(n.patch) + '" aria-current="' + (n.patch === S.selected ? 'true' : 'false') + '">' +
      '<span class="pn-tl-main"><span class="pn-tl-patch">' + E(n.patch) + '</span>' +
      (n.is_hotfix ? '<span class="pn-badge hf sm">热修</span>' : '') +
      (n.source === 'riot_en' ? '<span class="pn-badge riot sm">EN</span>' : '') +
      '</span>' +
      '<span class="pn-tl-meta"><span class="pn-tl-date">' + E(n.published_at || '') + '</span><span class="pn-tl-cnt">' + countEntries(n) + ' 条</span></span>' +
      '</button>').join('');
  }

  function renderVersion(node) {
    const host = el('pn-version');
    if (!host) return;
    if (!node) {
      host.innerHTML = '<div class="pn-empty">暂无版本更新数据。</div>';
      return;
    }
    const totalEntries = countEntries(node);
    const sections = (node.sections || []).filter((sec) => catMatch(sec.category)).map((sec, i) => ({ sec, entries: sec.entries || [], idx: i })).filter((x) => x.entries.length);
    const badges = [];
    if (node.is_hotfix) {
      badges.push('<span class="pn-badge hf">热修小补丁' + (node.parent_patch ? ' · 基于 ' + E(node.parent_patch) : '') + '</span>');
    } else {
      badges.push('<span class="pn-badge major">大版本更新</span>');
    }
    badges.push('<span class="pn-badge ' + (node.source === 'riot_en' ? 'riot' : 'major') + '">' + (node.source === 'riot_en' ? '来自 Riot 官方英文热修' : '国服官网') + '</span>');
    const links = [];
    const src = safeUrl(node.source_url);
    if (src) links.push('<a class="pn-btn primary" href="' + E(src) + '" target="_blank" rel="noopener">官方原文</a>');
    for (const cr of node.cross_refs || []) {
      const u = safeUrl(cr.url);
      if (u && u !== src) links.push('<a class="pn-btn" href="' + E(u) + '" target="_blank" rel="noopener">' + E(cr.label || 'Riot 英文原帖') + '</a>');
    }
    let notes = '';
    if (node.source === 'riot_en') {
      notes += '<div class="pn-source-note"><b>来自 Riot 官方英文热修</b>：国服尚未发布对应中文不停机更新公告时，由 Riot 官方 MID-PATCH UPDATES 自动补齐；可识别的英雄 / 羁绊 / 装备名已自动映射为中文，未映射的文本保留英文原文。</div>';
    } else if ((node.cross_refs || []).length) {
      const cr = (node.cross_refs || []).find((x) => x.source === 'riot_en');
      if (cr) {
        const extra = cr.dedup_score ? '按日期窗口 ±1 天与改动目标比对去重' : '提供英文原页对照';
        notes += '<div class="pn-cross-note">已对照 Riot 官方英文页面' + (cr.date_title ? '（' + E(cr.date_title) + ' · ' + E(cr.date || '') + '）' : '') + '：' + extra + '，正文采用国服中文公告。</div>';
      }
    }
    const toc = sections.length ? '<nav class="pn-toc" aria-label="本版本分类锚点目录">' + sections.map(({ sec, entries }, i) => {
      const id = 'pn-sec-' + encodeURIComponent(node.patch) + '-' + i;
      const st = shortType(sec);
      return '<a class="pn-toc-link" href="#' + E(id) + '" data-scroll="' + E(id) + '"><span>' + E(displayCategory(sec.category)) + '</span>' +
        (st ? '<small>' + E(st) + '</small>' : '') + '<b>' + entries.length + '</b></a>';
    }).join('') + '</nav>' : '';

    const sectionsHTML = sections.length ? sections.map(({ sec, entries }, i) => {
      const id = 'pn-sec-' + encodeURIComponent(node.patch) + '-' + i;
      const st = shortType(sec);
      return '<section class="pn-sec" id="' + E(id) + '">' +
        '<h3 class="pn-sec-title"><span class="pn-cat-tag lg">' + E(displayCategory(sec.category)) + '</span>' +
        (st ? '<span class="pn-type-tag">' + E(st) + '</span>' : '') +
        '<span class="pn-sec-count">' + entries.length + ' 条</span></h3>' +
        '<div class="pn-entries">' + entries.map((entry) => entryCardHTML(node, sec, entry, null, false)).join('') + '</div>' +
        '</section>';
    }).join('') : '<div class="pn-empty">当前分类筛选下，本版本没有对应改动。<br>可切换上方筛选或点击「全部」查看完整版本。</div>';

    host.innerHTML =
      '<header class="pn-v-head">' +
        '<div class="pn-v-badges">' + badges.join('') + '</div>' +
        '<h2 class="pn-v-title"><span class="pn-v-patch">' + E(node.patch) + '</span><span class="pn-v-tname">' + E(displayTitle(node)) + '</span></h2>' +
        '<div class="pn-v-meta">' +
          '<span>发布日期 <b>' + E(node.published_at || '未提供') + '</b></span>' +
          '<span>改动条目 <b>' + totalEntries + '</b></span>' +
          '<span>本页分类 <b>' + sections.length + '</b></span>' +
          '<span>来源 <b>' + E(node.source === 'riot_en' ? 'Riot 官方英文' : '国服官网') + '</b></span>' +
        '</div>' +
        (links.length ? '<div class="pn-v-links">' + links.join('') + '</div>' : '') +
        notes +
      '</header>' + toc + '<div class="pn-sections">' + sectionsHTML + '</div>';
  }

  function renderBrowse() {
    const visible = VERSIONS.filter((n) => !S.hotfixOnly || n.is_hotfix);
    if (!visible.some((n) => n.patch === S.selected)) S.selected = visible[0] ? visible[0].patch : null;
    renderTimeline(visible);
    const node = visible.find((n) => n.patch === S.selected) || null;
    renderVersion(node);
  }

  function renderAll() {
    updateFilterUI();
    const input = el('pn-q');
    const raw = input ? input.value.trim() : '';
    S.q = raw;
    const clearBtn = el('pn-q-clear');
    if (clearBtn) clearBtn.hidden = !raw;
    const resultsEl = el('pn-results');
    const browseEl = el('pn-browse');
    if (raw) {
      S.qinfo = buildQuery(raw);
      if (resultsEl) resultsEl.hidden = false;
      if (browseEl) browseEl.hidden = true;
      renderSearch(S.qinfo);
    } else {
      S.qinfo = null;
      if (resultsEl) resultsEl.hidden = true;
      if (browseEl) browseEl.hidden = false;
      renderBrowse();
    }
  }

  function updateFilterUI() {
    const host = el('pn-filters');
    if (!host) return;
    host.querySelectorAll('button[data-filter]').forEach((b) => {
      const k = b.getAttribute('data-filter');
      let on = false;
      if (k === 'all') on = !S.hotfixOnly && !S.category;
      else if (k === 'hotfix') on = S.hotfixOnly;
      else if (k.startsWith('cat:')) on = S.category === k.slice(4);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function openVersion(patch) {
    if (!VERSIONS.some((n) => n.patch === patch)) return;
    S.selected = patch;
    const input = el('pn-q');
    if (input) input.value = '';
    renderAll();
    try { history.replaceState(null, '', location.pathname + location.search + '#v=' + encodeURIComponent(patch)); } catch (e) {}
    const target = el('pn-browse');
    if (target) {
      const topbar = el('top');
      const offset = (topbar ? topbar.getBoundingClientRect().height : 56) + 10;
      const y = target.getBoundingClientRect().top + window.scrollY - offset;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    }
  }

  function readHashPatch() {
    const m = /^#v=(.+)$/.exec(location.hash || '');
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (e) { return null; }
  }

  function initShell(D) {
    const man = D.manifest || {};
    TFT.applyPatchChrome(man);
    const srcs = man.sources || {};
    const body = el('src-ver-body');
    if (body) {
      body.innerHTML = SRC_ORDER.filter((s) => srcs[s]).map((s) =>
        '<div class="src-ver-row"><span class="src-ver-name">' + E(TFT.sourceName(s)) + '</span>' +
        '<span class="src-ver-patch">' + E(srcs[s].patch || '版本未提供') + '</span></div>').join('') +
        '<div class="src-ver-note">版本更新页数据每日随采集链增量检查；旧版本走本地缓存。</div>';
    }
    const pn = D['patch-notes'] || {};
    const st = pn.stats || {};
    const statsEl = el('pn-hero-stats');
    if (statsEl) {
      const parts = [
        '<span class="pn-stat gold">收录版本 <b>' + E(st.versions != null ? st.versions : VERSIONS.length) + '</b></span>',
        '<span class="pn-stat">大版本 <b>' + E(st.majors != null ? st.majors : VERSIONS.filter((n) => !n.is_hotfix).length) + '</b></span>',
        '<span class="pn-stat">热修小补丁 <b>' + E(st.hotfixes != null ? st.hotfixes : VERSIONS.filter((n) => n.is_hotfix).length) + '</b></span>',
        '<span class="pn-stat">改动条目 <b>' + E(st.entries != null ? st.entries : VERSIONS.reduce((n, x) => n + countEntries(x), 0)) + '</b></span>',
        pn.latest_patch ? '<span class="pn-stat">最新 <b>' + E(pn.latest_patch) + '</b></span>' : '',
        pn.generated_at ? '<span class="pn-stat">更新于 <b>' + E(TFT.fmtTime(pn.generated_at)) + '</b></span>' : '',
      ];
      statsEl.innerHTML = parts.filter(Boolean).join('');
    }
    TFT.renderFooter(
      '<div><b>版本更新说明</b>：大版本公告来自国服官网（腾讯新闻列表 + 公告正文），国服热修来自不停机更新公告，海外热修来自 Riot 官方 MID-PATCH UPDATES。' +
      '同日期窗口（Riot 美西日期折算北京时间 ±1 天）且改动目标相同的热修优先采用国服中文正文，并附 Riot 英文原帖对照；国服尚未发布的新热修由 Riot 英文补齐并标注「来自 Riot 官方英文热修」，' +
      '可识别的英雄 / 羁绊 / 装备 / 海克斯名称自动映射中文，未映射文本保留英文原文。旧版本走本地缓存，每次采集只检查最新 2 个大版本的 Riot 热修与国服热修公告列表。</div>'
    );
  }

  function bindEvents() {
    const filters = el('pn-filters');
    if (filters) {
      filters.innerHTML = FILTERS.map((f) => '<button type="button" class="pn-filter" data-filter="' + E(f.k) + '" aria-pressed="false">' + E(f.label) + '</button>').join('');
      filters.addEventListener('click', (e) => {
        const b = e.target.closest ? e.target.closest('button[data-filter]') : null;
        if (!b) return;
        const k = b.getAttribute('data-filter');
        if (k === 'all') { S.hotfixOnly = false; S.category = null; }
        else if (k === 'hotfix') { S.hotfixOnly = !S.hotfixOnly; }
        else if (k.startsWith('cat:')) {
          const cat = k.slice(4);
          S.category = S.category === cat ? null : cat;
        }
        renderAll();
      });
    }
    const input = el('pn-q');
    let raf = 0;
    if (input) {
      input.addEventListener('input', () => {
        if (raf) cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => { raf = 0; renderAll(); });
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && input.value) {
          e.preventDefault();
          input.value = '';
          renderAll();
        }
      });
    }
    const clearBtn = el('pn-q-clear');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        if (input) { input.value = ''; input.focus(); }
        renderAll();
      });
    }
    const tl = el('pn-tl-list');
    if (tl) {
      tl.addEventListener('click', (e) => {
        const b = e.target.closest ? e.target.closest('button[data-version]') : null;
        if (!b) return;
        const patch = b.getAttribute('data-version');
        if (!patch) return;
        S.selected = patch;
        try { history.replaceState(null, '', location.pathname + location.search + '#v=' + encodeURIComponent(patch)); } catch (err) {}
        renderBrowse();
        if (window.matchMedia && window.matchMedia('(max-width: 768px)').matches) {
          const v = el('pn-version');
          if (v) {
            const topbar = el('top');
            const offset = (topbar ? topbar.getBoundingClientRect().height : 56) + 58;
            const y = v.getBoundingClientRect().top + window.scrollY - offset;
            window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
          }
        }
      });
    }
    const chips = el('pn-res-chips');
    if (chips) {
      chips.addEventListener('click', (e) => {
        const a = e.target.closest ? e.target.closest('[data-jump]') : null;
        if (!a) return;
        e.preventDefault();
        const id = a.getAttribute('data-jump');
        const t = id ? el(id) : null;
        if (!t) return;
        const topbar = el('top');
        const offset = (topbar ? topbar.getBoundingClientRect().height : 56) + 12;
        const y = t.getBoundingClientRect().top + window.scrollY - offset;
        window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
      });
    }
    const resList = el('pn-res-list');
    if (resList) {
      resList.addEventListener('click', (e) => {
        const b = e.target.closest ? e.target.closest('[data-open]') : null;
        if (!b) return;
        const patch = b.getAttribute('data-open');
        if (patch) openVersion(patch);
      });
    }
    const versionHost = el('pn-version');
    if (versionHost) {
      versionHost.addEventListener('click', (e) => {
        const a = e.target.closest ? e.target.closest('.pn-toc a[data-scroll]') : null;
        if (!a) return;
        e.preventDefault();
        const id = a.getAttribute('data-scroll');
        const t = id ? el(id) : null;
        if (!t) return;
        const topbar = el('top');
        const offset = (topbar ? topbar.getBoundingClientRect().height : 56) + 64;
        const y = t.getBoundingClientRect().top + window.scrollY - offset;
        window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
      });
    }
    window.addEventListener('hashchange', () => {
      const p = readHashPatch();
      if (p && p !== S.selected && VERSIONS.some((n) => n.patch === p)) {
        S.selected = p;
        if (!el('pn-q') || !el('pn-q').value.trim()) renderBrowse();
      }
    });
  }

  TFT.boot(['manifest', 'patch-notes'], function (D) {
    PN = D['patch-notes'] || {};
    VERSIONS = Array.isArray(PN.patches) ? PN.patches.slice() : [];
    ALIASES = PN.aliases || {};
    window.__tftPage = { ready: false, page: 'patches', versions: VERSIONS.length, hotfixes: VERSIONS.filter((n) => n.is_hotfix).length, matched: 0 };
    initShell(D);
    bindEvents();
    const hp = readHashPatch();
    if (hp && VERSIONS.some((n) => n.patch === hp)) S.selected = hp;
    renderAll();
    window.__tftPage.ready = true;
  });
})();
