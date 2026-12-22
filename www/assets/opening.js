/* 开局定阵页：星盘决策图（桌面/横屏） + 逐步网格/一图速查（竖屏） + 阵容详情抽屉。零外部依赖。 */
(function () {
  const el = (id) => document.getElementById(id);
  const E = TFT.esc;
  const BRANCHES = ['gold', 'violet', 'cyan', 'green', 'crimson', 'amber'];
  const branchVar = { gold: 'var(--gold)', violet: 'var(--violet)', cyan: 'var(--cyan)', green: 'var(--green)', crimson: 'var(--danger)', amber: 'var(--danger)' };
  const OPEN_SVG_ICONS = {
    'root-compass': '<svg class="open-ico-svg" viewBox="0 0 64 64" aria-hidden="true" focusable="false">' +
      '<path d="M32 4.5 56 18.5v27L32 59.5 8 45.5v-27Z" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round" opacity=".9"/>' +
      '<path d="M32 12.5 49.5 22.6v19.8L32 52.5 14.5 42.4V22.6Z" fill="currentColor" fill-opacity=".14" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' +
      '<path d="M32 17.5 36.6 27.4 46.5 32 36.6 36.6 32 46.5 27.4 36.6 17.5 32 27.4 27.4Z" fill="currentColor" opacity=".94"/>' +
      '<circle cx="32" cy="32" r="3.1" fill="var(--surface, #0b101b)" stroke="currentColor" stroke-width="1.8"/></svg>',
    'hex-prism': '<svg class="open-ico-svg" viewBox="0 0 64 64" aria-hidden="true" focusable="false">' +
      '<path d="M32 4.5 56.5 18.6v26.8L32 59.5 7.5 45.4V18.6Z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" opacity=".72"/>' +
      '<path d="M32 12 49.6 22.1v19.8L32 52 14.4 41.9V22.1Z" fill="currentColor" fill-opacity=".18" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round"/>' +
      '<path d="M32 17.2 36.4 27.6 46.8 32 36.4 36.4 32 46.8 27.6 36.4 17.2 32 27.6 27.6Z" fill="currentColor"/>' +
      '<path d="M32 25.8 34.5 29.5 38.2 32 34.5 34.5 32 38.2 29.5 34.5 25.8 32 29.5 29.5Z" fill="var(--surface, #0b101b)" opacity=".55"/>' +
      '<circle cx="32" cy="32" r="1.7" fill="currentColor"/></svg>',
    'gold-stars': '<svg class="open-ico-svg icon-gold" viewBox="0 0 64 64" aria-hidden="true" focusable="false">' +
      '<polygon points="23.5,26.8 26.9,35.4 36.1,35.9 28.9,41.8 31.3,50.7 23.5,45.7 15.7,50.7 18.1,41.8 10.9,35.9 20.1,35.4" fill="currentColor" stroke="var(--gold, #E2B75B)" stroke-width=".8" stroke-linejoin="round"/>' +
      '<polygon points="45.0,14.4 47.4,20.7 54.1,21.0 48.9,25.3 50.6,31.8 45.0,28.1 39.4,31.8 41.1,25.3 35.9,21.0 42.6,20.7" fill="currentColor" stroke="var(--gold, #E2B75B)" stroke-width=".8" stroke-linejoin="round" opacity=".88"/></svg>',
  };
  const MOBILE_MQ = '(max-width: 768px), (orientation: portrait) and (max-width: 1024px)';
  const SX = 1.75, SY = 0.7;
  const START_ROT = 10 * Math.PI / 180;
  const R1 = 170, R2 = 340, R3 = 490;
  const SIZES = { root: { w: 100, h: 108 }, condition: { w: 140, h: 100 } };
  const CARD_W = 168, CARD_H = 46, CARD_GAP = 6, CLUSTER_PAD = 6, CLUSTER_BORDER = 1, CLUSTER_OFFSET = 112;
  const MIN_SECTOR_GAP = 12 * Math.PI / 180;
  const WORLD_PAD = 48;
  const prefersReduced = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };

  const S = {
    tree: null, root: null, nodes: new Map(), leaves: [], famById: new Map(), consById: new Map(), world: { w: 2800, h: 2000 },
    view: { tx: 0, ty: 0, scale: 1 }, selectedId: null, hoverId: null,
    mobilePath: ['start'], mobileQuery: '', viewMode: null, userPickedMode: false,
    drawerLeaf: null, drawerLastFocus: null, detailPromises: new Map(),
    nodesEl: null, clustersEl: null, edgesEl: null, stageEl: null, wrapEl: null, raf: null, suppressClickUntil: 0, clusters: [], clusterByCond: new Map(),
  };

  function sourceOrder() { return ['datatft', 'tactics', 'opgg', 'metatft', 'tftlabs', 'lolchess', 'tftacademy']; }

  function initShell(D) {
    const man = D.manifest || {};
    const patch = TFT.latestPatch(man) || man.patch_family || '…';
    TFT.applyPatchChrome(man);
    if (el('ver-pill-label')) el('ver-pill-label').textContent = patch;
    const srcs = man.sources || {};
    if (el('src-ver-body')) {
      el('src-ver-body').innerHTML = sourceOrder().filter((s) => srcs[s]).map((s) =>
        '<div class="src-ver-row"><span class="src-ver-name">' + E(TFT.sourceName(s)) + '</span>' +
        '<span class="src-ver-patch">' + E(srcs[s].patch || '版本未提供') + '</span></div>').join('') +
        '<div class="src-ver-note">每日 12:00（北京时间）自动拉取各平台最新数据。</div>';
    }
    TFT.renderFooter(
      '<div><b>开局定阵说明</b>：分支条件与过渡要点为版本经验配置，终点阵容均关联当前主榜真实 <code>family_id</code>；' +
      '点开阵容卡可查看站位棋盘、核心装备、推荐海克斯与阵容码。节点坐标由 <code>data/opening-tree.json</code> 动态计算，所有节点不硬编码坐标。</div>'
    );
  }

  function iconHTML(node) {
    const ref = node.iconRef || '';
    const cat = TFT.data.catalog || {};
    if (node.iconType === 'svg' && ref && OPEN_SVG_ICONS[ref]) return OPEN_SVG_ICONS[ref];
    if (node.iconType !== 'text' && ref) {
      let src = '', name = '';
      if (node.iconType === 'equip') {
        const it = TFT.itemInfo(ref);
        if (it && it.ok) { src = it.src; name = it.name; }
      } else if (node.iconType === 'unit') {
        const it = TFT.unitInfo({ unit_key: ref });
        if (it && it.ok) { src = it.src; name = it.name; }
      } else if (node.iconType === 'trait') {
        const tr = (cat.traits || {})[ref];
        if (tr && tr.icon) {
          const nm = tr.name_cn || tr.name_en || ref;
          return '<span class="open-mask" role="img" aria-label="' + E(nm) + '" style="-webkit-mask-image:url(\'' + E(tr.icon) + '\');mask-image:url(\'' + E(tr.icon) + '\');"></span>';
        }
      } else if (node.iconType === 'augment') {
        const aug = (cat.augments || {})[ref];
        if (aug && aug.img) { src = 'assets/images/hex2/' + aug.img + '.png'; name = aug.name_cn || aug.name_en || ref; }
      }
      if (src) {
        return '<img src="' + E(src) + '" alt="' + E(name || node.label || '') + '" loading="lazy" decoding="async" data-fb="' +
          E((name || node.label || '?').slice(0, 1)) + '" data-fb-class="open-ico-ph">';
      }
    }
    return '<span class="open-glyph">' + E(String(ref || node.label || '阵').slice(0, 1)) + '</span>';
  }

  function prepareTree(treeDoc) {
    const rawRoot = treeDoc && treeDoc.root;
    if (!rawRoot) throw new Error('opening-tree.json 缺少 root');
    const famById = S.famById, consById = S.consById, nodes = new Map(), leaves = [];
    let autoId = 0;
    const warnings = [];
    function norm(raw, parent, depth, inheritedBranch, path) {
      if (!raw || typeof raw !== 'object') return null;
      const type = ['root', 'condition', 'comp'].indexOf(raw.type) >= 0 ? raw.type : 'condition';
      let id = raw.id ? String(raw.id) : (type + '-' + (++autoId));
      if (nodes.has(id)) id = id + '-' + (++autoId);
      const branch = BRANCHES.indexOf(raw.branch) >= 0 ? raw.branch : (inheritedBranch || 'gold');
      const rec = {
        id, type, label: raw.label || (type === 'root' ? '开局' : ''), sublabel: raw.sublabel || '',
        branch: type === 'root' ? (inheritedBranch || 'gold') : branch,
        iconType: raw.iconType || 'text', iconRef: raw.iconRef || '',
        _parent: parent ? parent.id : null, _depth: depth, _path: path.concat([id]), _children: [], _leafCount: 0,
      };
      if (type === 'comp') {
        const fam = famById.get(raw.family_id);
        if (!fam) { warnings.push('未知 family_id: ' + raw.family_id); return null; }
        rec.family_id = String(raw.family_id);
        rec.variant_id = raw.variant_id ? String(raw.variant_id) : null;
        rec.title = raw.title || fam.display_name || rec.family_id;
        rec.note = raw.note || '';
        rec.tags = Array.isArray(raw.tags) ? raw.tags.map(String) : [];
        rec.sources = Array.isArray(raw.sources) ? raw.sources.map(String) : [];
        rec.source_notes = Array.isArray(raw.source_notes)
          ? raw.source_notes.filter((x) => x && x.source && x.text).map((x) => ({ source: String(x.source), text: String(x.text) }))
          : [];
        rec._fam = fam;
        rec._cons = consById.get(rec.family_id) || null;
        nodes.set(rec.id, rec);
        leaves.push(rec);
        return rec;
      }
      const rawChildren = Array.isArray(raw.children) ? raw.children : [];
      const kids = rawChildren.map((ch) => norm(ch, rec, depth + 1, rec.branch, rec._path)).filter(Boolean);
      if (type !== 'root' && !kids.length) { warnings.push('空条件节点已忽略: ' + id); return null; }
      rec._children = kids;
      rec._leafCount = kids.reduce((s, k) => s + (k.type === 'comp' ? 1 : k._leafCount), 0);
      nodes.set(rec.id, rec);
      return rec;
    }
    S.root = norm(rawRoot, null, 0, 'gold', []);
    if (!S.root) throw new Error('决策树根节点无效');
    // root 的 branch 用首个分支颜色，仅作根高亮
    S.root.branch = (S.root._children[0] && S.root._children[0].branch) || 'gold';
    S.nodes = nodes;
    S.leaves = leaves;
    for (const leaf of leaves) leaf._pathNodes = leaf._path.map((id) => nodes.get(id)).filter(Boolean);
    if (warnings.length) console.warn('opening-tree:', warnings);
    return warnings;
  }

  /* ---------- 加权互斥扇区 + 宽屏椭圆 + 终点簇状卡片组 ---------- */
  function computeLayout() {
    const root = S.root;
    S.clusters = [];
    S.clusterByCond = new Map();
    for (const n of S.nodes.values()) {
      n._condChildren = (n._children || []).filter((c) => c.type !== 'comp');
      n._compChildren = (n._children || []).filter((c) => c.type === 'comp');
      n._cluster = null;
    }
    function terminalCount(n) {
      if (n.type === 'comp') return 0;
      const kids = n._condChildren || [];
      if (!kids.length) return (n._compChildren || []).length ? 1 : 0;
      const sum = kids.reduce((s, c) => s + terminalCount(c), 0);
      return sum || ((n._compChildren || []).length ? 1 : 0);
    }
    const branches = root._condChildren || [];
    const nB = branches.length;
    const weights = branches.map((b) => Math.max(1, terminalCount(b)));
    const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
    const usable = Math.max(0, Math.PI * 2 - MIN_SECTOR_GAP * nB);
    let cursor = -Math.PI / 2 + MIN_SECTOR_GAP / 2 + START_ROT;

    function assignSub(n, a0, a1) {
      const kids = n._condChildren || [];
      if (!kids.length) return;
      const nK = kids.length;
      kids.forEach((c, j) => {
        const s0 = a0 + (a1 - a0) * j / nK;
        const s1 = a0 + (a1 - a0) * (j + 1) / nK;
        c._sector = [s0, s1];
        c._angle = (s0 + s1) / 2;
        assignSub(c, s0, s1);
      });
    }
    branches.forEach((b, i) => {
      const span = usable * weights[i] / totalWeight;
      b._sector = [cursor, cursor + span];
      b._angle = cursor + span / 2;
      assignSub(b, cursor, cursor + span);
      cursor += span + MIN_SECTOR_GAP;
    });
    root._angle = 0; root._r = 0; root._x = 0; root._y = 0;

    const polar = [];
    const level2Nodes = [];
    for (const n of S.nodes.values()) {
      if (n.type === 'comp' || n === root) continue;
      const d = n._depth;
      const r = d <= 1 ? R1 : d === 2 ? R2 : d === 3 ? R3 : R3 + (d - 3) * 140;
      n._r = r;
      n._x = r * SX * Math.cos(n._angle);
      n._y = r * SY * Math.sin(n._angle);
      if (d === 2) level2Nodes.push(n);
      polar.push(n);
    }
    // 具体转职/英雄专属强化拆分后二级条件变多：按角度交错内外半径，保持扇区角度不变，避免相邻节点/簇重叠
    if (level2Nodes.length > 14) {
      level2Nodes.sort((a, b) => a._angle - b._angle);
      const STAGGER_R = level2Nodes.length > 28 ? 170 : 145;
      level2Nodes.forEach((n, i) => {
        if (i % 2 === 1) {
          n._r = R2 + STAGGER_R;
          n._x = n._r * SX * Math.cos(n._angle);
          n._y = n._r * SY * Math.sin(n._angle);
        }
      });
    }

    // 条件节点防重叠：保守包围盒沿各自射线小幅外推，保持角度/扇区不变
    const nodeApprox = (n) => {
      if (n.type === 'root') return { ref: n, x: n._x, y: n._y, w: 112, h: 112 };
      const isBranch = n._depth === 1;
      return { ref: n, x: n._x, y: n._y + (isBranch ? 16 : 22), w: 142, h: isBranch ? 86 : 92 };
    };
    const nodeOverlap = (a, b, pad = 4) => a.x - a.w / 2 < b.x + b.w / 2 + pad && a.x + a.w / 2 + pad > b.x - b.w / 2 &&
      a.y - a.h / 2 < b.y + b.h / 2 + pad && a.y + a.h / 2 + pad > b.y - b.h / 2;
    const polarNodeBoxes = polar.map(nodeApprox);
    for (let iter = 0; iter < 600; iter++) {
      let changed = false;
      for (let i = 0; i < polarNodeBoxes.length; i++) {
        for (let j = i + 1; j < polarNodeBoxes.length; j++) {
          const a = polarNodeBoxes[i], b = polarNodeBoxes[j];
          if (!nodeOverlap(a, b)) continue;
          let movers = [];
          const am = a.ref._depth >= 2, bm = b.ref._depth >= 2;
          if (am && bm) movers = [Math.hypot(a.ref._x, a.ref._y) >= Math.hypot(b.ref._x, b.ref._y) ? a : b];
          else if (am) movers = [a];
          else if (bm) movers = [b];
          for (const m of movers) {
            const n = m.ref;
            const len = Math.hypot(n._x, n._y) || 1;
            const ux = n._x / len, uy = n._y / len;
            n._r += 2.5; n._x += ux * 2.5; n._y += uy * 2.5;
            m.x = n._x; m.y = n._y + 22;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    // 终点簇：沿条件节点的同一径向射线向外；正上/正下且 ≥3 张卡用 2 列网格，左右翼用纵向列
    for (const n of S.nodes.values()) {
      if (n.type === 'comp' || !n._compChildren.length) continue;
      const count = n._compChildren.length;
      const visAngle = Math.atan2(n._y, n._x);
      const nearVertical = Math.abs(Math.sin(n._angle)) >= 0.93;
      // 大簇改为多列网格，避免纵向长列把整张星盘撑得过高（初始缩放过小/Mobile 不可读）
      const cols = count >= 14 ? 3 : ((nearVertical && count >= 3) || count >= 6 ? 2 : 1);
      const grid2 = cols > 1;
      const rows = Math.ceil(count / cols);
      const w = cols * CARD_W + (cols - 1) * CARD_GAP + 2 * (CLUSTER_PAD + CLUSTER_BORDER);
      const h = rows * CARD_H + (rows - 1) * CARD_GAP + 2 * (CLUSTER_PAD + CLUSTER_BORDER);
      let ux = 0, uy = -1;
      if (n._r > 0) {
        const len = Math.hypot(n._x, n._y) || 1;
        ux = n._x / len; uy = n._y / len;
      }
      const nodeR = n.type === 'root' ? 36 : n._depth === 1 ? 28 : 23;
      const support = Math.abs(ux) * w / 2 + Math.abs(uy) * h / 2;
      const off = nodeR + CLUSTER_OFFSET + support;
      const cl = {
        id: n.id + ':cluster', condId: n.id, comps: n._compChildren, branch: n.branch,
        w, h, cols, rows, grid2, ux, uy, x: n._x + ux * off, y: n._y + uy * off,
      };
      S.clusters.push(cl);
      S.clusterByCond.set(n.id, cl);
      n._cluster = cl;
      for (const c of n._compChildren) c._cluster = cl;
    }

    // 簇间/簇与节点防重叠：保持各自径向射线，仅把更靠外的一个沿射线外推（避免双向放大）
    const PAD = 8;
    const nodeBoxes = polar.map(nodeApprox);
    const overlap = (a, b) => a.x - a.w / 2 < b.x + b.w / 2 + PAD && a.x + a.w / 2 + PAD > b.x - b.w / 2 &&
      a.y - a.h / 2 < b.y + b.h / 2 + PAD && a.y + a.h / 2 + PAD > b.y - b.h / 2;
    const radialDist = (c) => Math.hypot(c.x, c.y);
    for (let iter = 0; iter < 4000; iter++) {
      let changed = false;
      for (let i = 0; i < S.clusters.length; i++) {
        const a = S.clusters[i];
        for (let j = i + 1; j < S.clusters.length; j++) {
          const b = S.clusters[j];
          if (!overlap(a, b)) continue;
          const outer = radialDist(a) >= radialDist(b) ? a : b;
          outer.x += outer.ux * 2.2; outer.y += outer.uy * 2.2;
          changed = true;
        }
        for (const nb of nodeBoxes) {
          if (!overlap(a, nb)) continue;
          a.x += a.ux * 2.2; a.y += a.uy * 2.2;
          changed = true;
        }
      }
      if (!changed) break;
    }
    for (const cl of S.clusters) {
      cl.comps.forEach((c, i) => {
        const col = cl.cols > 1 ? i % cl.cols : 0;
        const row = cl.cols > 1 ? Math.floor(i / cl.cols) : i;
        c._x = cl.x - cl.w / 2 + CLUSTER_BORDER + CLUSTER_PAD + CARD_W / 2 + col * (CARD_W + CARD_GAP);
        c._y = cl.y - cl.h / 2 + CLUSTER_BORDER + CLUSTER_PAD + CARD_H / 2 + row * (CARD_H + CARD_GAP);
        c._cluster = cl;
      });
    }

    // 世界画布自适应（正坐标）
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of polar) {
      const sz = SIZES[n.type] || SIZES.condition;
      minX = Math.min(minX, n._x - sz.w / 2); maxX = Math.max(maxX, n._x + sz.w / 2);
      minY = Math.min(minY, n._y - sz.h / 2); maxY = Math.max(maxY, n._y + sz.h / 2);
    }
    for (const cl of S.clusters) {
      minX = Math.min(minX, cl.x - cl.w / 2); maxX = Math.max(maxX, cl.x + cl.w / 2);
      minY = Math.min(minY, cl.y - cl.h / 2); maxY = Math.max(maxY, cl.y + cl.h / 2);
    }
    const padX = 90, padTop = 90, padBottom = 80;
    const shiftX = padX - minX, shiftY = padTop - minY;
    for (const n of S.nodes.values()) { n._x += shiftX; n._y += shiftY; }
    for (const cl of S.clusters) { cl.x += shiftX; cl.y += shiftY; }
    root._x = shiftX; root._y = shiftY;
    S.world = { w: Math.ceil((maxX - minX) + padX * 2), h: Math.ceil((maxY - minY) + padTop + padBottom) };

    S.edges = [];
    for (const n of S.nodes.values()) {
      if (n.type === 'comp' || !n._parent) continue;
      const p = S.nodes.get(n._parent);
      if (!p) continue;
      S.edges.push({ kind: 'polar', id: 'e:' + p.id + '>' + n.id, from: p.id, to: n.id, branch: n.branch || p.branch || 'gold', fromNode: p, toNode: n });
    }
    for (const cl of S.clusters) {
      S.edges.push({ kind: 'cluster', id: 'e:' + cl.condId + '>' + cl.id, from: cl.condId, to: cl.id, branch: cl.branch || 'gold', cluster: cl });
    }
  }

  function polarEdgePath(p, n) {
    // 直线连接：无回勾/无垂直法向偏移
    return 'M' + p._x.toFixed(1) + ' ' + p._y.toFixed(1) + ' L' + n._x.toFixed(1) + ' ' + n._y.toFixed(1);
  }

  function clusterEdgePath(cl) {
    const cond = S.nodes.get(cl.condId);
    // 终点簇靠近星盘圆心一侧的中点：以根节点为圆心判断水平/垂直边
    const hw = cl.w / 2, hh = cl.h / 2;
    const dx = S.root._x - cl.x, dy = S.root._y - cl.y;
    let ax, ay;
    if (Math.abs(dx) * hh >= Math.abs(dy) * hw) {
      ax = cl.x + (dx >= 0 ? hw : -hw); ay = cl.y;
    } else {
      ax = cl.x; ay = cl.y + (dy >= 0 ? hh : -hh);
    }
    return 'M' + cond._x.toFixed(1) + ' ' + cond._y.toFixed(1) + ' L' + ax.toFixed(1) + ' ' + ay.toFixed(1);
  }

  function tierBadge(leaf) {
    const score = leaf._cons && leaf._cons.consensus_score != null ? Number(leaf._cons.consensus_score) : null;
    if (score == null) return '';
    const tier = TFT.tierOf(score);
    return '<span class="tier ' + E(tier) + '">' + E(tier) + '</span>';
  }
  function carryAvatar(fam, cls) {
    const c = fam && fam.carry || {};
    const icon = c.icon || '';
    const name = c.name || '主C';
    if (!icon) return '<span class="' + E(cls) + ' oc-avatar-ph">' + E(name.slice(0, 1)) + '</span>';
    return '<img class="' + E(cls || 'oc-avatar') + '" src="' + E(icon) + '" alt="' + E(name) + '" loading="lazy" decoding="async" data-fb="' + E(name.slice(0, 2)) + '" data-fb-class="ph">';
  }
  function nodeHTML(n) {
    const style = 'left:' + n._x.toFixed(1) + 'px;top:' + n._y.toFixed(1) + 'px';
    if (n.type === 'root') {
      return '<button type="button" class="opening-node node-root b-' + E(n.branch) + '" data-node-id="' + E(n.id) + '" data-depth="0" style="' + style + '" title="' +
        E(n.label + (n.sublabel ? ' · ' + n.sublabel : '')) + '" aria-label="' + E(n.label + (n.sublabel ? '：' + n.sublabel : '')) + '">' +
        '<span class="on-root-ico">' + ((n.iconType === 'svg' && OPEN_SVG_ICONS[n.iconRef]) ? iconHTML(n) : ('<span class="on-root-glyph">' + E(String(n.iconRef || n.label || '开').slice(0, 1)) + '</span>')) + '</span>' +
        '<span class="on-root-label">' + E(n.label || '开局') + '</span></button>';
    }
    if (n.type === 'comp') return '';
    const tip = n.label + (n.sublabel ? ' · ' + n.sublabel : '') + ' · 含 ' + n._leafCount + ' 套阵容';
    return '<button type="button" class="opening-node node-cond level-' + E(n._depth) + ' b-' + E(n.branch) + '" data-node-id="' + E(n.id) + '" data-depth="' + E(n._depth) + '" style="' + style + '" title="' + E(tip) + '" aria-label="' + E(tip) + '">' +
      '<span class="on-cond-ico">' + iconHTML(n) + '</span>' +
      '<span class="on-cond-label">' + E(n.label) + '</span></button>';
  }
  function clusterCardHTML(n) {
    const fam = n._fam || {};
    const score = n._cons && n._cons.consensus_score != null ? TFT.num(n._cons.consensus_score, 1) : '';
    const tip = n.title + (n.note ? ' · ' + n.note : '') + ((n.tags || []).length ? ' · ' + n.tags.join(' / ') : '') + (score ? ' · 强度 ' + score : '');
    return '<button type="button" class="cluster-card b-' + E(n.branch) + '" data-node-id="' + E(n.id) + '" data-family-id="' + E(n.family_id) + '" title="' + E(tip) + '">' +
      carryAvatar(fam, 'cc-avatar') +
      '<span class="cc-name">' + E(n.title) + '</span>' + tierBadge(n) + '</button>';
  }
  function clusterHTML(cl) {
    const cards = cl.comps.map(clusterCardHTML).join('');
    const cls = 'comp-cluster opening-cluster b-' + E(cl.branch) + (cl.cols === 3 ? ' grid-3' : cl.cols === 2 ? ' grid-2' : ' col-1');
    return '<div class="' + cls + '" data-cluster-id="' + E(cl.id) + '" data-cond-id="' + E(cl.condId) + '" data-node-id="' + E(cl.condId) + '" data-cluster="1" style="left:' + cl.x.toFixed(1) + 'px;top:' + cl.y.toFixed(1) + 'px;width:' + cl.w + 'px;height:' + cl.h + 'px">' + cards + '</div>';
  }

  function renderCanvas() {
    const ww = (S.world && S.world.w) || 2800, wh = (S.world && S.world.h) || 2000;
    const worldEl = el('opening-world');
    if (worldEl) { worldEl.style.width = ww + 'px'; worldEl.style.height = wh + 'px'; }
    if (S.edgesEl) { S.edgesEl.setAttribute('width', ww); S.edgesEl.setAttribute('height', wh); S.edgesEl.setAttribute('viewBox', '0 0 ' + ww + ' ' + wh); }
    S.nodesEl.innerHTML = Array.from(S.nodes.values()).filter((n) => n.type !== 'comp').map(nodeHTML).join('');
    S.clustersEl.innerHTML = S.clusters.map(clusterHTML).join('');
    S.edgesEl.innerHTML = S.edges.map((e) => {
      const d = e.kind === 'cluster' ? clusterEdgePath(e.cluster) : polarEdgePath(e.fromNode, e.toNode);
      return '<path class="open-edge b-' + E(e.branch) + (e.kind === 'cluster' ? ' edge-cluster' : ' edge-polar') + '" data-edge-kind="' + E(e.kind) + '" data-from="' + E(e.from) + '" data-to="' + E(e.to) + '" d="' + d + '"></path>';
    }).join('');
  }

  const supportsCssZoom = (() => {
    try { return typeof CSS !== 'undefined' && CSS.supports && CSS.supports('zoom', '1'); } catch (e) { return false; }
  })();
  function applyTransform() {
    const world = el('opening-world');
    if (!world) return;
    const t = 'translate(' + S.view.tx.toFixed(2) + 'px,' + S.view.ty.toFixed(2) + 'px)';
    if (supportsCssZoom) {
      // 布局级缩放：文字/图标/矢量线按当前倍率重新栅格化，避免 transform: scale 放大低分辨率图层发虚；
      // CSS zoom 会同时缩放 transform translate，因此平移量换算为 world 坐标（tx / scale）才能保持屏幕空间居中/拖拽 1:1
      const sc = S.view.scale || 1;
      world.style.zoom = sc.toFixed(4);
      world.style.transform = 'translate(' + (S.view.tx / sc).toFixed(2) + 'px,' + (S.view.ty / sc).toFixed(2) + 'px)';
    } else {
      world.style.zoom = '';
      world.style.transform = t + ' scale(' + S.view.scale.toFixed(4) + ')';
    }
  }

  function measureCanvasBBox() {
    // 真实 DOM boundingBox（含溢出子标签），以 world 坐标返回
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const worldEl = el('opening-world');
    if (!worldEl || !worldEl.offsetWidth) return { x0, y0, x1, y1 };
    const wr = worldEl.getBoundingClientRect();
    const z = wr.width / worldEl.offsetWidth || 1;
    const add = (cx, cy, w, h) => {
      x0 = Math.min(x0, cx - w / 2); x1 = Math.max(x1, cx + w / 2);
      y0 = Math.min(y0, cy - h / 2); y1 = Math.max(y1, cy + h / 2);
    };
    const readRect = (target) => {
      const r = target.getBoundingClientRect();
      if (!r.width && !r.height) return;
      add((r.left + r.width / 2 - wr.left) / z, (r.top + r.height / 2 - wr.top) / z, r.width / z, r.height / z);
    };
    const readNode = (el) => {
      const kids = el.querySelectorAll(':scope > .on-root-ico, :scope > .on-root-label, :scope > .on-cond-ico, :scope > .on-cond-label');
      if (!kids.length) { readRect(el); return; }
      kids.forEach(readRect);
    };
    if (S.nodesEl) S.nodesEl.querySelectorAll('.opening-node').forEach(readNode);
    if (S.clustersEl) S.clustersEl.querySelectorAll('.comp-cluster').forEach(readRect);
    return { x0, y0, x1, y1 };
  }

  function fitView(instant) {
    const stage = S.stageEl;
    if (!stage) return;
    const vw = stage.clientWidth || 1000, vh = stage.clientHeight || 640;
    const b = measureCanvasBBox();
    if (!Number.isFinite(b.x0)) return;
    const pad = WORLD_PAD;
    const cw = Math.max(1, b.x1 - b.x0);
    const ch = Math.max(1, b.y1 - b.y0);
    const scale = Math.max(0.16, Math.min(2.0, Math.min((vw - (pad + 2) * 2) / cw, (vh - (pad + 2) * 2) / ch)));
    const tx = (vw - cw * scale) / 2 - b.x0 * scale;
    const ty = (vh - ch * scale) / 2 - b.y0 * scale;
    setView({ tx, ty, scale }, !instant);
  }

  function setView(v, animate) {
    if (!animate || prefersReduced()) {
      if (S.raf) cancelAnimationFrame(S.raf);
      S.raf = null;
      S.view = { tx: v.tx, ty: v.ty, scale: v.scale };
      applyTransform();
      return;
    }
    if (S.raf) cancelAnimationFrame(S.raf);
    const from = Object.assign({}, S.view), to = v, t0 = performance.now(), ms = 260;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      S.view = { tx: from.tx + (to.tx - from.tx) * e, ty: from.ty + (to.ty - from.ty) * e, scale: from.scale + (to.scale - from.scale) * e };
      applyTransform();
      if (k < 1) S.raf = requestAnimationFrame(step); else S.raf = null;
    };
    S.raf = requestAnimationFrame(step);
  }

  function centerOnNode(n, animate, boost) {
    if (!n || !S.stageEl) return;
    const vw = S.stageEl.clientWidth || 1000, vh = S.stageEl.clientHeight || 640;
    const target = boost ? Math.max(S.view.scale, boost === true ? 0.95 : Number(boost) || 0.95) : S.view.scale;
    setView({ tx: vw / 2 - n._x * target, ty: vh / 2 + 18 - n._y * target, scale: target }, animate);
  }

  /* ---------- 路径高亮 / 面包屑 / 一级分支快捷导览 ---------- */
  function updateHighlight() {
    const activeId = S.hoverId || S.selectedId;
    const active = activeId ? S.nodes.get(activeId) : null;
    const pathSet = active ? new Set(active._path) : null;
    const relatedSet = pathSet ? new Set(pathSet) : null;
    if (active && active.type !== 'comp') {
      (function addSub(n) {
        for (const c of n._children || []) {
          relatedSet.add(c.id);
          if (c.type !== 'comp') addSub(c);
        }
      })(active);
    }
    if (S.nodesEl) {
      S.nodesEl.querySelectorAll('.opening-node').forEach((elNode) => {
        const id = elNode.getAttribute('data-node-id');
        if (!active) { elNode.classList.remove('is-path', 'is-dim'); return; }
        const onPath = pathSet.has(id);
        elNode.classList.toggle('is-path', onPath);
        elNode.classList.toggle('is-dim', !relatedSet.has(id));
      });
    }
    if (S.clustersEl) {
      S.clustersEl.querySelectorAll('.cluster-card').forEach((card) => {
        const id = card.getAttribute('data-node-id');
        if (!active) { card.classList.remove('is-path', 'is-dim'); return; }
        const onPath = pathSet.has(id);
        card.classList.toggle('is-path', onPath);
        card.classList.toggle('is-dim', !relatedSet.has(id));
      });
    }
    if (S.edgesEl) {
      S.edgesEl.querySelectorAll('.open-edge').forEach((edge) => {
        if (!active) { edge.classList.remove('is-path', 'is-dim'); return; }
        const from = edge.getAttribute('data-from');
        const to = edge.getAttribute('data-to');
        const kind = edge.getAttribute('data-edge-kind');
        let onPath = false, related = false;
        if (kind === 'cluster') {
          const cl = S.clusterByCond.get(from);
          if (active.type === 'comp' && active._parent === from) onPath = true;
          related = onPath || (relatedSet.has(from) && relatedSet.has(active.type === 'comp' ? active.id : (cl && cl.comps[0] ? cl.comps[0].id : '')));
          if (active.type !== 'comp' && relatedSet.has(from)) related = true;
        } else {
          onPath = pathSet.has(from) && pathSet.has(to);
          related = onPath || (relatedSet.has(from) && relatedSet.has(to));
        }
        edge.classList.toggle('is-path', onPath);
        edge.classList.toggle('is-dim', !onPath && !related);
      });
    }
    updateQuicknav();
  }

  function labelOf(n) { return n.type === 'comp' ? (n.title || n.family_id) : (n.label || n.id); }

  function updateCrumbs() {
    const box = el('opening-crumbs');
    if (!box) return;
    const active = S.selectedId ? S.nodes.get(S.selectedId) : null;
    const chain = active ? active._path.map((id) => S.nodes.get(id)).filter(Boolean) : [S.root];
    if (!chain || !chain.length) { box.innerHTML = ''; return; }
    const last = chain[chain.length - 1];
    box.innerHTML = chain.map((n, i) => {
      const isLast = i === chain.length - 1;
      const cls = 'crumb-btn b-' + E(n.branch || 'gold') + (isLast ? ' is-last' : '');
      return '<button type="button" class="' + cls + '" data-crumb-id="' + E(n.id) + '">' +
        (isLast ? '' : '✓ ') + E(labelOf(n)) + '</button>' +
        (isLast ? '' : '<span class="crumb-sep" aria-hidden="true">›</span>');
    }).join('');
  }

  function branchOfActive() {
    const active = S.selectedId ? S.nodes.get(S.selectedId) : null;
    if (!active) return null;
    return active._path.map((id) => S.nodes.get(id)).find((n) => n && n._depth === 1) || null;
  }
  function updateQuicknav() {
    const box = el('opening-quicknav');
    if (!box) return;
    const br = branchOfActive();
    box.querySelectorAll('[data-branch-focus]').forEach((btn) => {
      const k = btn.getAttribute('data-branch-focus');
      const on = k === (br ? br.id : 'all');
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }
  function renderQuicknav() {
    const box = el('opening-quicknav');
    if (!box || !S.root) return;
    box.innerHTML = '<button type="button" class="quick-pill" data-branch-focus="all">全部全景</button>' +
      S.root._children.map((b) =>
        '<button type="button" class="quick-pill b-' + E(b.branch) + '" data-branch-focus="' + E(b.id) + '"><span class="lg-dot"></span>' + E(b.label) + '</button>').join('');
  }
  function focusBranch(b) {
    if (!b || !S.stageEl) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    (function walk(n) {
      if (n.type !== 'comp') {
        const sz = SIZES[n.type] || SIZES.condition;
        x0 = Math.min(x0, n._x - sz.w / 2); x1 = Math.max(x1, n._x + sz.w / 2);
        y0 = Math.min(y0, n._y - sz.h / 2); y1 = Math.max(y1, n._y + sz.h / 2);
      }
      if (n._cluster) {
        const c = n._cluster;
        x0 = Math.min(x0, c.x - c.w / 2); x1 = Math.max(x1, c.x + c.w / 2);
        y0 = Math.min(y0, c.y - c.h / 2); y1 = Math.max(y1, c.y + c.h / 2);
      }
      for (const kid of n._children || []) if (kid.type !== 'comp') walk(kid);
    })(b);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const vw = S.stageEl.clientWidth || 1000, vh = S.stageEl.clientHeight || 640;
    const target = 1.05;
    setView({ tx: vw / 2 - cx * target, ty: vh / 2 - cy * target, scale: target }, true);
  }
  function bindQuicknav() {
    const box = el('opening-quicknav');
    if (!box) return;
    box.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-branch-focus]');
      if (!btn) return;
      const id = btn.getAttribute('data-branch-focus');
      if (id === 'all') {
        S.selectedId = null; S.hoverId = null;
        updateHighlight(); updateCrumbs();
        fitView(true);
        return;
      }
      const b = S.nodes.get(id);
      if (!b) return;
      S.hoverId = null; S.selectedId = id;
      updateHighlight(); updateCrumbs();
      focusBranch(b);
    });
  }

  function selectNode(id, center) {
    const rec = S.nodes.get(id);
    if (!rec) return;
    S.selectedId = id;
    updateHighlight();
    updateCrumbs();
    if (center) centerOnNode(rec, true);
  }

  function bindCanvas() {
    const stage = S.stageEl;
    let drag = null;
    const bindEvents = (rootEl) => {
      if (!rootEl) return;
      rootEl.addEventListener('pointerover', (e) => {
        const n = e.target.closest('[data-node-id]');
        if (!n || n.getAttribute('data-cluster') === '1') return;
        S.hoverId = n.getAttribute('data-node-id');
        updateHighlight();
      });
      rootEl.addEventListener('pointerout', (e) => {
        const n = e.target.closest('[data-node-id]');
        if (!n || n.getAttribute('data-cluster') === '1') return;
        if (n.contains(e.relatedTarget)) return;
        S.hoverId = null;
        updateHighlight();
      });
      rootEl.addEventListener('focusin', (e) => {
        const n = e.target.closest('.opening-node, .cluster-card');
        if (n) { S.hoverId = n.getAttribute('data-node-id'); updateHighlight(); }
      });
      rootEl.addEventListener('focusout', () => {
        if (S.hoverId) { S.hoverId = null; updateHighlight(); }
      });
      rootEl.addEventListener('click', (e) => {
        if (Date.now() < S.suppressClickUntil) return;
        const n = e.target.closest('.opening-node, .cluster-card');
        if (!n) return;
        const rec = S.nodes.get(n.getAttribute('data-node-id'));
        if (!rec) return;
        selectNode(rec.id, false);
        if (rec.type === 'comp') openDrawer(rec);
        else centerOnNode(rec, true, 0.95);
      });
    };
    bindEvents(S.nodesEl);
    bindEvents(S.clustersEl);
    el('opening-crumbs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-crumb-id]');
      if (!b) return;
      const id = b.getAttribute('data-crumb-id');
      const rec = S.nodes.get(id);
      selectNode(id, false);
      if (rec && rec.type === 'root') fitView(true);
      else if (rec) centerOnNode(rec, true, 0.95);
    });
    stage.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: S.view.tx, oy: S.view.ty, moved: false, captured: false };
    });
    stage.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) > 4) {
        drag.moved = true;
        stage.classList.add('dragging');
        try { stage.setPointerCapture(e.pointerId); drag.captured = true; } catch (err) {}
      }
      if (drag.moved) {
        S.view.tx = drag.ox + dx; S.view.ty = drag.oy + dy;
        applyTransform();
      }
    });
    const endDrag = (e) => {
      if (!drag) return;
      const was = drag.moved;
      if (drag.captured) { try { stage.releasePointerCapture(drag.id); } catch (err) {} }
      drag = null;
      stage.classList.remove('dragging');
      if (was) S.suppressClickUntil = Date.now() + 180;
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('wheel', (e) => {
      if (S.viewMode !== 'graph') return;
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      const factor = Math.exp(-e.deltaY * 0.0012);
      const ns = Math.max(0.18, Math.min(2.4, S.view.scale * factor));
      const k = ns / S.view.scale;
      S.view.tx = mx - (mx - S.view.tx) * k;
      S.view.ty = my - (my - S.view.ty) * k;
      S.view.scale = ns;
      applyTransform();
    }, { passive: false });
    el('open-zoom-in').addEventListener('click', () => zoomBy(1.2));
    el('open-zoom-out').addEventListener('click', () => zoomBy(1 / 1.2));
    el('open-fit').addEventListener('click', () => fitView(false));
    const legendBtn = el('open-legend-btn'), legend = el('open-legend');
    legendBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const show = legend.hidden;
      legend.hidden = !show;
      legendBtn.setAttribute('aria-expanded', String(show));
    });
    document.addEventListener('click', (e) => {
      if (!legend.hidden && !legend.contains(e.target) && e.target !== legendBtn) {
        legend.hidden = true; legendBtn.setAttribute('aria-expanded', 'false');
      }
    });
  }

  function zoomBy(k) {
    const stage = S.stageEl;
    const vw = stage.clientWidth || 1000, vh = stage.clientHeight || 640;
    const ns = Math.max(0.18, Math.min(2.4, S.view.scale * k));
    const ratio = ns / S.view.scale;
    S.view.tx = vw / 2 - (vw / 2 - S.view.tx) * ratio;
    S.view.ty = vh / 2 - (vh / 2 - S.view.ty) * ratio;
    S.view.scale = ns;
    applyTransform();
  }

  /* ---------- 视图状态机（graph / grid / table）+ 竖屏移动布局 ---------- */
  const mobileMq = window.matchMedia(MOBILE_MQ);
  const VIEW_MODES = ['graph', 'grid', 'table'];
  function defaultViewMode() {
    return mobileMq.matches ? 'grid' : 'graph';
  }
  function currentNode() { return S.nodes.get(S.mobilePath[S.mobilePath.length - 1]) || S.root; }
  function syncViewSwitchUI() {
    document.querySelectorAll('#opening-view-switch [data-view-mode]').forEach((btn) => {
      const on = btn.getAttribute('data-view-mode') === S.viewMode;
      btn.setAttribute('aria-pressed', String(on));
      btn.classList.toggle('is-active', on);
    });
  }
  function pathWithoutComp(rec) {
    return (rec && rec._path ? rec._path : ['start']).filter((id) => {
      const n = S.nodes.get(id);
      return n && n.type !== 'comp';
    });
  }
  function syncMobilePathFromGraph() {
    if (S.viewMode !== 'graph' && S.selectedId) {
      const rec = S.nodes.get(S.selectedId);
      if (rec && rec._path) {
        const p = pathWithoutComp(rec);
        if (p.length && p[0] === 'start') S.mobilePath = p;
      }
    }
  }
  function syncGraphSelectionFromMobile() {
    const cur = currentNode();
    if (!cur) return;
    S.selectedId = cur.id;
    updateHighlight();
    updateCrumbs();
  }
  function applyViewVisibility(m) {
    S.viewMode = m;
    document.body.dataset.openingView = m;
    document.body.classList.toggle('opening-force-canvas', m === 'graph');
    syncViewSwitchUI();
    if (window.__tftPage) window.__tftPage.viewMode = m;
  }
  function setViewMode(mode, opts) {
    opts = opts || {};
    const m = VIEW_MODES.indexOf(mode) >= 0 ? mode : defaultViewMode();
    const prev = S.viewMode;
    if (opts.user) S.userPickedMode = true;
    if (m === prev && !opts.initial) {
      syncViewSwitchUI();
      if (m === 'graph') requestAnimationFrame(() => fitView(true));
      else renderMobile();
      return;
    }
    if (m === 'graph') {
      if (prev && prev !== 'graph') syncGraphSelectionFromMobile();
      applyViewVisibility(m);
      requestAnimationFrame(() => fitView(true));
    } else {
      if (prev === 'graph') syncMobilePathFromGraph();
      applyViewVisibility(m);
      renderMobile();
    }
  }
  function syncDefaultViewMode() {
    if (S.userPickedMode || !S.viewMode) return;
    const def = defaultViewMode();
    if (S.viewMode !== def) setViewMode(def, { user: false });
  }
  function bindViewSwitch() {
    document.querySelectorAll('#opening-view-switch [data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', () => setViewMode(btn.getAttribute('data-view-mode'), { user: true }));
    });
    window.addEventListener('orientationchange', () => {
      setTimeout(() => {
        syncDefaultViewMode();
        if (S.viewMode === 'graph' && S.stageEl) requestAnimationFrame(() => fitView(true));
      }, 80);
    });
    window.addEventListener('resize', TFT.debounce(() => {
      syncDefaultViewMode();
      if (S.viewMode === 'graph' && S.stageEl) requestAnimationFrame(() => fitView(true));
    }, 60));
    if (mobileMq.addEventListener) mobileMq.addEventListener('change', syncDefaultViewMode);
    else if (mobileMq.addListener) mobileMq.addListener(syncDefaultViewMode);
  }

  function renderChips() {
    const box = el('opening-chips');
    if (!box) return;
    const cur = currentNode();
    box.className = 'open-chips b-' + (cur.branch || 'gold');
    box.innerHTML = S.mobilePath.map((id, i) => {
      const n = S.nodes.get(id);
      if (!n) return '';
      const isLast = i === S.mobilePath.length - 1;
      return '<button type="button" class="chip-btn' + (isLast ? ' is-last' : '') + '" data-mchip="' + E(id) + '">' + E(labelOf(n)) + '</button>' +
        (isLast ? '' : '<span class="chip-sep" aria-hidden="true">›</span>');
    }).join('');
  }

  function condCardHTML(n) {
    const sub = n.sublabel ? '<span class="oc-desc">' + E(n.sublabel) + '</span>' : '';
    return '<button type="button" class="open-card cond b-' + E(n.branch) + '" data-step-id="' + E(n.id) + '">' +
      '<span class="oc-ico">' + iconHTML(n) + '</span>' +
      '<span class="oc-name">' + E(n.label) + '</span>' + sub +
      '<span class="oc-badge">含 ' + E(n._leafCount) + ' 套阵容 / ' + E(n._children.length) + ' 个分支</span></button>';
  }

  function compCardHTML(n) {
    const fam = n._fam || {};
    const tier = tierBadge(n);
    const score = n._cons && n._cons.consensus_score != null ? TFT.num(n._cons.consensus_score, 1) : '';
    const tags = (n.tags || []).map((t) => '<span class="oc-tag">' + E(t) + '</span>').join('');
    return '<button type="button" class="open-card comp b-' + E(n.branch) + '" data-open-comp="' + E(n.id) + '" data-family-id="' + E(n.family_id) + '">' +
      '<span class="oc-comp-top">' + carryAvatar(fam, 'oc-avatar') +
        '<span class="oc-comp-title"><span class="oc-comp-name">' + E(n.title) + '</span>' +
        '<span class="oc-comp-meta">' + tier + (score ? '<span class="oc-score">强度 ' + E(score) + '</span>' : '') + '</span></span></span>' +
      '<span class="open-core" data-core-for="' + E(n.family_id) + '" data-core-node="' + E(n.id) + '"><span class="oc-core-empty">核心棋子…</span></span>' +
      (n.note ? '<span class="oc-note">' + E(n.note) + '</span>' : '') +
      (tags ? '<span class="oc-tags">' + tags + '</span>' : '') +
      '</button>';
  }

  function pickDisplayVariant(leaf, vs) {
    const list = vs || [];
    const hasPos = (x) => !!(x && x.positioning && x.positioning.units && x.positioning.units.length);
    const preferred = leaf && leaf.variant_id ? list.find((x) => x.variant_id === leaf.variant_id) : null;
    if (preferred && hasPos(preferred)) return preferred;
    const pos = list.find(hasPos);
    if (pos) return pos;
    if (preferred) return preferred;
    return list.slice().sort((a, b) => (b.sample_size == null ? -1 : b.sample_size) - (a.sample_size == null ? -1 : a.sample_size))[0] || list[0] || null;
  }
  function coreUnitsOf(detail, leaf) {
    const vs = detail && detail.variants || [];
    const v = pickDisplayVariant(leaf, vs);
    const roster = (v && v.roster) || [];
    const carryName = leaf && leaf._fam && leaf._fam.carry && leaf._fam.carry.name;
    return roster.slice().sort((a, b) => {
      const ca = a.name === carryName ? 1 : 0, cb = b.name === carryName ? 1 : 0;
      return (cb - ca) || ((Number(b.cost) || 0) - (Number(a.cost) || 0));
    }).slice(0, 4);
  }

  function renderCoreUnits(container, detail, leaf) {
    if (!container) return;
    const units = coreUnitsOf(detail, leaf);
    if (!units.length) { container.innerHTML = '<span class="oc-core-empty">暂无棋子</span>'; return; }
    container.innerHTML = units.map((u) => {
      const info = TFT.unitInfo(u);
      const src = info.src || u.icon || '';
      const name = info.name || u.name || u.unit_key;
      return '<span class="oc-core-unit">' +
        (src ? '<img src="' + E(src) + '" alt="' + E(name) + '" loading="lazy" decoding="async" data-fb="' + E(String(name).slice(0, 1)) + '" data-fb-class="ph">' : '') +
        E(name) + '</span>';
    }).join('');
  }

  function loadDetail(fid) {
    if (S.detailPromises.has(fid)) return S.detailPromises.get(fid);
    const p = TFT.loadFamilyDetail(fid);
    S.detailPromises.set(fid, p);
    p.catch(() => S.detailPromises.delete(fid));
    return p;
  }

  function hydrateCores(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll('[data-core-for]').forEach((box) => {
      if (box.dataset.loading === '1' || box.dataset.loaded === '1') return;
      box.dataset.loading = '1';
      const fid = box.getAttribute('data-core-for');
      const leaf = S.leaves.find((l) => l.id === box.getAttribute('data-core-node')) || null;
      loadDetail(fid).then((detail) => {
        box.dataset.loaded = '1';
        renderCoreUnits(box, detail, leaf);
      }).catch(() => {
        box.dataset.loaded = '1';
        box.innerHTML = '<span class="oc-core-empty">核心棋子在阵容详情中查看</span>';
      });
    });
  }

  function renderStep(animate) {
    const stepEl = el('opening-step');
    if (!stepEl) return;
    const cur = currentNode();
    const children = cur._children || [];
    if (!children.length) {
      stepEl.innerHTML = '<div class="open-step-empty">已到终点层，点击上方路径可返回上一级。</div>';
      return;
    }
    const hasComp = children.some((c) => c.type === 'comp');
    const head = '<div class="open-step-head"><span class="open-step-title">' + E(cur.type === 'root' ? '选择开局方向' : cur.label) + '</span>' +
      '<span class="open-step-hint">' + (hasComp ? '点击阵容卡查看站位、装备与海克斯' : '选择最接近当前局面的开局条件') + '</span></div>';
    const cards = children.map((c) => c.type === 'comp' ? compCardHTML(c) : condCardHTML(c)).join('');
    stepEl.innerHTML = head + '<div class="open-grid">' + cards + '</div>';
    if (animate && !prefersReduced()) {
      stepEl.classList.remove('anim-next');
      void stepEl.offsetWidth;
      stepEl.classList.add('anim-next');
    }
    hydrateCores(stepEl);
  }

  function pathText(leaf) {
    return leaf._pathNodes.filter((n) => n.type !== 'root' && n.type !== 'comp').map(labelOf).join(' › ');
  }

  function renderList() {
    const listEl = el('opening-list');
    if (!listEl) return;
    const q = S.mobileQuery.trim().toLowerCase();
    const groups = new Map();
    let total = 0;
    for (const leaf of S.leaves) {
      const chain = leaf._pathNodes.filter((n) => n.type !== 'root' && n.type !== 'comp');
      const branchKey = leaf.branch;
      const hay = [leaf.title, leaf.note, (leaf.tags || []).join(' '), chain.map(labelOf).join(' ')].join(' ').toLowerCase();
      if (q && hay.indexOf(q) < 0) continue;
      if (!groups.has(branchKey)) groups.set(branchKey, { head: chain[0] || leaf._pathNodes[1] || leaf, rows: [] });
      groups.get(branchKey).rows.push({ leaf, chain });
      total++;
    }
    const countEl = el('opening-filter-count');
    if (countEl) countEl.textContent = (q ? '匹配 ' : '') + total + ' / ' + S.leaves.length + ' 套';
    if (!total) {
      listEl.innerHTML = '<div class="open-list-empty">没有匹配「' + E(S.mobileQuery) + '」的开局条件或阵容，换个关键词试试。</div>';
      return;
    }
    listEl.innerHTML = Array.from(groups.entries()).map(([branch, g]) => {
      const head = g.head;
      const rows = g.rows.map(({ leaf, chain }) => {
        const tier = tierBadge(leaf);
        const chainHtml = chain.map((n, i) => (i ? '<span class="ol-sep" aria-hidden="true">›</span>' : '') +
          '<span class="ol-step">' + E(labelOf(n)) + '</span>').join('');
        return '<button type="button" class="open-list-row b-' + E(branch) + '" data-list-leaf="' + E(leaf.id) + '">' +
          '<span class="open-list-chain"><span class="ol-ico">' + iconHTML(head) + '</span>' + chainHtml + '</span>' +
          '<span class="open-list-target">' + tier + '<span class="ol-title">' + E(leaf.title) + '</span></span></button>';
      }).join('');
      return '<section class="open-list-group b-' + E(branch) + '"><header class="open-list-head"><span class="lg-dot"></span>' +
        E(head.label || branch) + '<span class="small">' + g.rows.length + ' 套</span></header>' + rows + '</section>';
    }).join('');
  }

  function renderMobile() {
    if (!el('opening-mobile')) return;
    // keep graph selection in sync with current grid/table path
    if (S.viewMode !== 'graph') {
      const cur = currentNode();
      if (cur) { S.selectedId = cur.id; updateHighlight(); updateCrumbs(); }
    }
    renderChips();
    const back = el('open-back'), reset = el('open-reset');
    if (back) back.disabled = S.mobilePath.length <= 1;
    if (reset) reset.disabled = S.mobilePath.length <= 1;
    const mode = S.viewMode === 'table' ? 'table' : 'grid';
    const stepEl = el('opening-step'), listEl = el('opening-list'), filterWrap = el('opening-filter-wrap');
    if (stepEl) stepEl.hidden = mode !== 'grid';
    if (listEl) listEl.hidden = mode !== 'table';
    if (filterWrap) filterWrap.hidden = mode !== 'table';
    if (mode === 'table') renderList();
    else if (mode === 'grid') renderStep(false);
  }

  function bindMobile() {
    el('opening-chips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-mchip]');
      if (!b) return;
      const id = b.getAttribute('data-mchip');
      const idx = S.mobilePath.indexOf(id);
      if (idx >= 0) { S.mobilePath = S.mobilePath.slice(0, idx + 1); renderMobile(); }
    });
    el('open-back').addEventListener('click', () => {
      if (S.mobilePath.length > 1) { S.mobilePath.pop(); renderMobile(); }
    });
    el('open-reset').addEventListener('click', () => {
      S.mobilePath = ['start']; renderMobile();
    });
    const filter = el('opening-filter');
    filter.addEventListener('input', TFT.debounce(() => { S.mobileQuery = filter.value || ''; renderList(); }, 100));
    el('opening-step').addEventListener('click', (e) => {
      const c = e.target.closest('[data-step-id]');
      if (c) {
        const id = c.getAttribute('data-step-id');
        const rec = S.nodes.get(id);
        if (rec && rec.type !== 'comp') {
          S.mobilePath.push(id);
          renderMobile();
          window.scrollTo({ top: 0, behavior: 'instant' });
        }
        return;
      }
      const comp = e.target.closest('[data-open-comp]');
      if (comp) {
        const rec = S.nodes.get(comp.getAttribute('data-open-comp'));
        if (rec) openDrawer(rec);
      }
    });
    el('opening-list').addEventListener('click', (e) => {
      const row = e.target.closest('[data-list-leaf]');
      if (!row) return;
      const leaf = S.nodes.get(row.getAttribute('data-list-leaf'));
      if (leaf) openDrawer(leaf);
    });
  }

  /* ---------- 阵容详情抽屉 ---------- */
  function gearHTML(v) {
    const units = (v.roster || []).filter((u) => TFT.itemSlots(u).length).slice(0, 6);
    if (!units.length) return '';
    const rows = units.map((u) => {
      const info = TFT.unitInfo(u);
      const src = info.src || u.icon || '';
      const items = TFT.itemSlots(u).map((it) => {
        const label = it.name + (it.raw && it.raw !== it.name ? '（' + it.raw + '）' : '');
        if (it.ok && it.src) {
          return '<span class="itemico" title="' + E(label) + '">' +
            '<img src="' + E(it.src) + '" alt="' + E(it.name) + '" title="' + E(label) + '" width="24" height="24" loading="lazy" decoding="async" data-fb="?" data-fb-class="ph"></span>';
        }
        return '<span class="itemico ph" title="' + E(label + (it.reason ? ' — ' + it.reason : '')) + '">' +
          '<span class="gear-item-ph" aria-hidden="true">' + E(String(it.name || '?').slice(0, 1)) + '</span></span>';
      }).join('');
      return '<div class="open-gear-row"><span class="og-unit">' +
        (src ? '<img src="' + E(src) + '" alt="' + E(info.name || u.name || '') + '" width="24" height="24" loading="lazy" decoding="async" data-fb="?" data-fb-class="ph">' : '') +
        E(info.name || u.name || u.unit_key) + '</span><span class="open-gear-items">' + items + '</span></div>';
    }).join('');
    return '<div class="open-drawer-section-title">核心装备</div><div class="open-gear">' + rows + '</div>';
  }

  const DRAWER_HEX_NATURAL_W = 7 * 58 + 6 * 4 + 31;
  function fitDrawerBoard() {
    const board = document.querySelector('#opening-drawer-body .open-drawer-board');
    if (!board || !board.querySelector('.hexboard')) return;
    const cs = getComputedStyle(board);
    const innerW = board.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    if (!(innerW > 0)) return;
    const scale = Math.max(0.35, Math.min(1, (innerW - 1) / DRAWER_HEX_NATURAL_W));
    board.style.setProperty('--hex-scale', scale.toFixed(4));
  }

  function sourceBadge(s) {
    return (typeof TFT.sourceTag === 'function') ? TFT.sourceTag(s) : '<span class="src-tag ' + E(s) + '">' + E(TFT.sourceName ? TFT.sourceName(s) : s) + '</span>';
  }
  function sourceBlockHTML(leaf) {
    const srcs = Array.isArray(leaf.sources) ? leaf.sources : [];
    const notes = Array.isArray(leaf.source_notes) ? leaf.source_notes : [];
    if (!srcs.length && !notes.length) return '';
    const grouped = [];
    for (const n of notes) {
      let g = grouped.find((x) => x.text === n.text);
      if (!g) { g = { text: n.text, sources: [] }; grouped.push(g); }
      if (g.sources.indexOf(n.source) < 0) g.sources.push(n.source);
    }
    const badges = srcs.length ? '<div class="open-source-badges">' + srcs.map(sourceBadge).join('') + '</div>' : '';
    const rows = grouped.length ? '<div class="open-source-notes">' + grouped.map((g) =>
      '<div class="open-source-note"><span class="osn-src">' + g.sources.map(sourceBadge).join('') + '</span>' +
      '<span class="osn-text">' + E(g.text) + '</span></div>').join('') + '</div>' : '';
    return '<div class="open-source-block"><div class="open-drawer-section-title">定阵来源</div>' + badges + rows + '</div>';
  }
  function drawerShell(leaf, inner) {
    const fam = leaf._fam || {};
    const cons = leaf._cons || {};
    const chain = leaf._pathNodes.filter((n) => n.type !== 'root' && n.type !== 'comp').map(labelOf);
    const tier = cons.consensus_score != null ? TFT.tierOf(Number(cons.consensus_score)) : null;
    const score = cons.consensus_score != null ? TFT.num(cons.consensus_score, 1) : '';
    const tags = (leaf.tags || []).map((t) => '<span class="oc-tag">' + E(t) + '</span>').join('');
    const hasSourceNotes = Array.isArray(leaf.source_notes) && leaf.source_notes.length > 0;
    return '<div class="open-drawer-kicker-path">定阵路径：' + E('开局' + (chain.length ? ' › ' + chain.join(' › ') : '')) + '</div>' +
      '<div class="open-drawer-badges">' +
      (tier ? '<span class="tier ' + E(tier) + '">' + E(tier) + '</span>' : '') +
      (score ? '<span class="oc-score">综合强度 ' + E(score) + '</span>' : '') +
      '<span class="small">' + E(fam.display_name || leaf.family_id) + '</span></div>' +
      sourceBlockHTML(leaf) +
      ((leaf.note && !hasSourceNotes) ? '<div class="open-note">' + E(leaf.note) + '</div>' : '') +
      (tags ? '<div class="oc-tags">' + tags + '</div>' : '') +
      inner;
  }

  function openDrawer(leaf) {
    if (!leaf) return;
    S.drawerLastFocus = document.activeElement;
    S.drawerLeaf = leaf;
    S.selectedId = leaf.id;
    updateHighlight();
    updateCrumbs();
    const drawer = el('opening-drawer');
    el('opening-drawer-title').textContent = leaf.title || leaf.family_id;
    el('opening-drawer-kicker').textContent = '定阵详情 · ' + leaf.family_id;
    const body = el('opening-drawer-body');
    body.innerHTML = drawerShell(leaf, '<div class="open-drawer-loading">正在加载阵容站位与详情…</div>');
    drawer.hidden = false;
    document.body.classList.add('opening-drawer-open');
    const closeBtn = el('opening-drawer-close');
    try { closeBtn.focus({ preventScroll: true }); } catch (e) {}
    loadDetail(leaf.family_id).then((detail) => {
      if (S.drawerLeaf !== leaf) return;
      const vs = detail.variants || [];
      const v = pickDisplayVariant(leaf, vs);
      if (!v) { body.innerHTML = drawerShell(leaf, '<div class="open-drawer-error">未找到可用变体数据。</div>'); return; }
      const board = (v.positioning && v.positioning.units && v.positioning.units.length)
        ? TFT.hexBoardHTML(v.roster, v.positioning)
        : TFT.boardHTML(v.roster, v.positioning);
      const aug = TFT.augmentsHTML(leaf.family_id, v.variant_id);
      const code = TFT.codeRowHTML(v, false);
      const sample = v.sample_size == null ? '样本不公开' : '样本 ' + TFT.sample(v.sample_size);
      const variantLine = '展示变体：' + (v.variant_id || '') + ' · ' + TFT.sourceName(v.source) +
        (v.source_comp_name ? ' · ' + v.source_comp_name : '') + ' · ' + sample;
      const inner = drawerShell(leaf,
        '<div class="open-drawer-section-title">站位棋盘</div>' +
        '<div class="open-drawer-board">' + board + '</div>' +
        '<div class="open-drawer-variant-line">' + E(variantLine) + '</div>' +
        gearHTML(v) +
        '<div class="open-drawer-section-title">推荐海克斯</div>' + aug +
        '<div class="open-drawer-section-title">阵容码</div>' + code +
        '<div class="open-drawer-variant-line">' + E(TFT.codeOrderNote()) + '</div>' +
        '<div class="open-detail-actions"><a class="open-detail-link" href="index.html#' + encodeURIComponent(leaf.family_id) + '">去阵容榜查看 →</a>' +
        (() => {
          const carryName = leaf._fam && leaf._fam.carry && leaf._fam.carry.name;
          const carryUnit = (v.roster || []).find((u) => (u.name || '') === carryName) || (v.roster || []).slice().sort((a, b) => (Number(b.cost) || 0) - (Number(a.cost) || 0))[0];
          const href = carryUnit && TFT.unitItemsHref(carryUnit) ? TFT.unitItemsHref(carryUnit) : 'items.html';
          return '<a class="open-detail-link" href="' + E(href) + '">主C装备查询 →</a>';
        })() + '</div>');
      body.innerHTML = inner;
      body.scrollTop = 0;
      fitDrawerBoard();
      requestAnimationFrame(() => fitDrawerBoard());
    }).catch((err) => {
      if (S.drawerLeaf !== leaf) return;
      body.innerHTML = drawerShell(leaf, '<div class="open-drawer-error">阵容详情加载失败：' + E(err && err.message ? err.message : String(err)) + '</div>');
    });
  }

  function closeDrawer() {
    const drawer = el('opening-drawer');
    if (!drawer || drawer.hidden) return;
    drawer.hidden = true;
    document.body.classList.remove('opening-drawer-open');
    S.drawerLeaf = null;
    if (S.drawerLastFocus && S.drawerLastFocus.focus) { try { S.drawerLastFocus.focus({ preventScroll: true }); } catch (e) {} }
    S.drawerLastFocus = null;
  }

  function bindDrawer() {
    el('opening-drawer-close').addEventListener('click', closeDrawer);
    el('opening-drawer-mask').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeDrawer();
    });
    window.addEventListener('resize', fitDrawerBoard);
  }

  /* ---------- 启动 ---------- */
  TFT.boot(['manifest', 'catalog', 'families-index', 'consensus', 'augments', 'opening-tree'], function (D) {
    window.__tftPage = { ready: false, page: 'opening', nodes: 0, comps: 0, viewMode: null };
    try {
      initShell(D);
      const famDoc = D['families-index'] || D.families || {};
      S.famById = new Map((famDoc.families || []).map((f) => [f.family_id, f]));
      S.consById = new Map(((D.consensus && D.consensus.ranking) || []).map((r) => [r.family_id, r]));
      prepareTree(D['opening-tree']);
      computeLayout();
      S.nodesEl = el('opening-nodes');
      S.clustersEl = el('opening-clusters');
      S.edgesEl = el('opening-edges');
      S.stageEl = el('opening-stage');
      S.wrapEl = el('opening-canvas-wrap');
      renderCanvas();
      renderQuicknav();
      bindCanvas();
      bindQuicknav();
      el('opening-mobile').hidden = false;
      bindMobile();
      bindViewSwitch();
      bindDrawer();
      updateCrumbs();
      updateHighlight();
      setViewMode(defaultViewMode(), { initial: true });
      const markReady = () => {
        if (S.viewMode === 'graph' && S.stageEl) fitView(true);
        requestAnimationFrame(() => {
          if (S.viewMode === 'graph' && S.stageEl) fitView(true);
          window.__tftPage.nodes = S.nodes.size;
          window.__tftPage.comps = S.leaves.length;
          window.__tftPage.ready = true;
        });
      };
      markReady();
    } catch (err) {
      console.error('opening init failed:', err);
      const main = el('main');
      if (main) main.innerHTML = '<div class="open-drawer-error" style="margin:20px auto;max-width:640px">开局定阵数据加载失败：' + E(err && err.message ? err.message : String(err)) + '</div>';
    }
  });
})();
