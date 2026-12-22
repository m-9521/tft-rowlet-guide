/* 四页共享渲染（共识 / 跨服 / 纹章 / 机制）· 按页最小加载 + 交互工具栏 */
(function () {
  const el = id => document.getElementById(id);
  const has = id => !!el(id);
  const srcOrder = ['datatft', 'tactics', 'opgg', 'metatft', 'tftlabs', 'lolchess', 'tftacademy'];
  let S = {};

  const LOADS = {
    index: ['manifest', 'consensus', 'families-index'],
    diff: ['manifest', 'divergence', 'families-index'],
    emblems: ['manifest', 'families-index', 'mechanics', 'catalog'],
    mechanics: ['manifest', 'consensus', 'families-index', 'mechanics'],
    augments: ['manifest', 'augment-lineups-index'],
  };

  function boot(which) {
    TFT.boot(LOADS[which], async function (D) {
      window.__tftPage = { ready: false, page: which, rankedRows: 0, diffAllRows: 0, diffShown: 0, mechanics: 'n/a' };
      initShared(D);
      markNav(which);
      if (which === 'index') renderConsensus();
      else if (which === 'diff') renderDiff();
      else if (which === 'emblems') {
        window.__tftPage.mechanics = 'ready';
        const em = await TFT.tryLoad('emblems-multi');
        renderEmblems(D.mechanics, em);
      }
      else if (which === 'mechanics') { window.__tftPage.mechanics = 'ready'; renderMechPage(D.mechanics); }
      else if (which === 'augments') renderAugmentsPage();
      TFT.renderFooter(footerExtra(which));
      window.__tftPage.ready = true;
      if (which === 'index') { handleHash(); window.addEventListener('hashchange', handleHash); }
    });
  }

  function initShared(D) {
    const man = D.manifest, cons = D.consensus || null, div = D.divergence || null, fam = TFT.familyData();
    const famById = new Map((fam.families || []).map(f => [f.family_id, f]));
    const rankedIds = new Set(cons ? cons.ranking.map(r => r.family_id) : []);
    const datatftById = new Map();
    for (const f of fam.families || []) for (const v of f.variants || []) {
      if (v.source === 'datatft' && v.source_comp_id != null) datatftById.set(String(v.source_comp_id), { family_id: f.family_id, name: v.name_cn });
    }
    const patch = TFT.latestPatch(man) || man.patch_family || '未提供';
    const mc = man.counts || {};
    const mainPairs = div ? mainPairCount(div) : (mc.divergence_pairs != null ? mc.divergence_pairs - (mc.regional_pairs_low_sample_flagged || 0) : null);
    S = { man, cons, div, fam, famById, rankedIds, datatftById, patch, mainPairs };

    const pill = el('ver-pill-label');
    if (pill) pill.textContent = patch;
    TFT.applyPatchChrome(man);
    if (has('kpi')) {
      const ranked = cons ? cons.ranking.length : (mc.consensus_ranked != null ? mc.consensus_ranked : '—');
      el('kpi').innerHTML =
        '<span class="kpi-item gold">当前版本 <b>' + TFT.esc(patch) + '</b></span>' +
        '<span class="kpi-item">主榜阵容 <b>' + TFT.esc(ranked) + '</b></span>' +
        '<span class="kpi-item">汇总平台 <b>' + srcOrder.filter(s => man.sources && man.sources[s]).length + '</b></span>' +
        '<span class="kpi-item">更新 <b>每日 12:00</b></span>' +
        (mainPairs != null ? '<span class="kpi-item">各服风向 <b>' + TFT.esc(mainPairs) + '</b> 组</span>' : '');
    }
    renderCaliber();
    renderSrcVer();
  }

  function markNav(which) {
    document.querySelectorAll('.topnav a[data-nav]').forEach(a => {
      if (a.getAttribute('data-nav') === which) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  function footerExtra(which) {
    const map = {
      index: '<div><b>排名说明</b>：综合强度 = 国服 DataTFT 与外服 OP.GG / Tactics.tools / MetaTFT 四平台各自榜内排名百分位的加权中位数；平台分歧越大，说明外服与国服理解差距越大。</div>',
      diff: '<div><b>对照说明</b>：地区差值 = 该地区表现 − 全球基准；只对比平均名次 / 前四率 / 登顶率，仅在同平台、同段位、同时段下比较，不硬算跨平台差值。</div>',
      emblems: '<div><b>转职说明</b>：多源并列展示各平台实际字段，不做跨源平均；DataTFT / MetaTFT / Tactics.tools 的 <code>delta</code> 均来自源站基准差值（负值越大提升越明显），OP.GG 阵容页仅提供整套阵容口径无纹章基准对比，策展源（TFT Academy / TFT Labs / LoLCHESS）仅标「攻略推荐」不编造统计数值；样本低于 50 场仅作参考。</div>',
      mechanics: '<div><b>资料说明</b>：解锁任务、羁绊人数、D 牌节奏与开局信号均来自实战统计与官方设定，缺省项如实留空不脑补。</div>',
      augments: '<div><b>强化反查说明</b>：推荐关系由各源公开的「阵容 → 强化」逐条反转为「强化 → 推荐阵容」（与阵容详情页同一份数据），来源 TFT Labs / LoLCHESS / TFT Academy 策展、DataTFT 阵容详情页、MetaTFT Pro Augments；只展示源站推荐，不编造、不做胜率排名。</div>',
    };
    return map[which] || '';
  }

  /* ---------- 口径抽屉 ---------- */
  function mainPairCount(div) {
    const small = new Set((div.counts || {}).low_sample_regions || []);
    const excl = new Set((div.counts || {}).excluded_regions || []);
    return (div.pairs || []).filter(p => !small.has(p.b.region) && !excl.has(p.b.region)).length;
  }
  function renderCaliber() {
    if (!has('cal-grid')) return;
    const { man, cons, fam, patch, mainPairs } = S;
    const recon = (cons && cons.counts && cons.counts.reconciliation) || {};
    const mc = man.counts || {};
    el('cal-grid').innerHTML = [
      ['当前版本', TFT.esc(patch) + ' <small>（赛季 S19）</small>'],
      ['打分平台', 'DataTFT / Tactics.tools / OP.GG / MetaTFT <small>（主榜四平台综合评分）</small>'],
      ['排名算法', '源内按有效样本量做经验贝叶斯均名平滑，再取多平台加权中位数并按平台覆盖度向中性 50 置信收缩 <small>（原始平均名次保留展示）</small>'],
      ['特殊条件', '英雄强化 / 特定转职 / 神器 / 情境限定阵容保留主榜，名称下方以「特殊条件」徽章标注，并纳入开局定阵专属分支'],
      ['攻略站位', 'TFT Labs / LoLCHESS / TFT Academy <small>（提供精细站位与海克斯，不参与打分）</small>'],
      ['阵容统计', TFT.esc(recon.families_total != null ? recon.families_total : ((fam.counts || {}).families || mc.families || '—')) + ' 套体系 <small>· 主榜 ' + TFT.esc(cons ? cons.ranking.length : mc.consensus_ranked) + ' 套</small>'],
      ['各服差异', TFT.esc(mc.divergence_pairs != null ? mc.divergence_pairs : '—') + ' 条记录 <small>· 主力大区 ' + TFT.esc(mainPairs != null ? mainPairs : '—') + ' 条</small>'],
      ['衡量指标', '平均名次 / 前四率 / 登顶率 <small>（出场份额只展示）</small>'],
      ['样本情况', '未公开对局数的平台直接标「不公开」<small>，绝不编造</small>'],
      ['数据更新', '每日 12:00 自动刷新 <small>· 点右上角看各平台补丁</small>'],
    ].map(([k, v]) => '<div class="cal-card"><div class="k">' + TFT.esc(k) + '</div><div class="v">' + v + '</div></div>').join('');
    if (has('recon') && cons) renderRecon();
  }
  function renderRecon() {
    const { cons } = S;
    const recon = (cons.counts && cons.counts.reconciliation) || {};
    const low = cons.excluded_low_sample || [];
    const anom = cons.excluded_anomaly || [];
    const lowFamilies = new Set(low.map(x => x.family_id));
    const lowIncluded = new Set(low.filter(x => x.family_included).map(x => x.family_id));
    const sitN = (cons.ranking || []).filter(r => r.is_situational).length;
    el('recon').innerHTML =
      '<b>阵容总账</b>：共收录 ' + TFT.esc(recon.families_total) + ' 套阵容体系 = <b>' + TFT.esc(recon.ranked) + '</b> 套进入主榜 + ' +
      TFT.esc(recon.low_sample_only) + ' 套样本偏少 + ' + TFT.esc(recon.anomaly_only) + ' 套数据异常 + ' +
      TFT.esc(recon.curated_only_no_metrics) + ' 套仅攻略无战绩（未归类/漏算 ' + TFT.esc(recon.unaccounted) + '）。' +
      (sitN ? '<div class="small" style="margin-top:4px">其中 <b>' + sitN + '</b> 套为特殊条件阵容（英雄强化 / 特定转职 / 神器 / 情境限定），保留在主榜并以「特殊条件」徽章标注，可在开局定阵对应分支查看。</div>' : '') +
      '<div class="small" style="margin-top:4px">注：共 ' + low.length + ' 条各平台支线构筑因对局样本不足暂不参与打分（涉及 ' + lowFamilies.size +
      ' 套体系，其中 ' + lowIncluded.size + ' 套仍有大样本主流版本留在主榜），想看明细可点下方「暂未入榜的分支」。</div>';
  }

  /* ---------- 顶栏版本弹层内容 ---------- */
  function renderSrcVer() {
    if (!has('src-ver-body')) return;
    const srcs = S.man.sources || {};
    el('src-ver-body').innerHTML = srcOrder.filter(s => srcs[s]).map(s =>
      '<div class="src-ver-row"><span class="src-ver-name">' + TFT.esc(TFT.sourceName(s)) + '</span>' +
      '<span class="src-ver-patch">' + TFT.esc(srcs[s].patch || '版本未提供') + '</span></div>').join('') +
      '<div class="src-ver-note">每日 12:00（北京时间）自动拉取各平台最新数据。</div>';
  }

  /* ================= 共识榜（index） ================= */
  function pctCell(r, s) {
    const v = r.percentile_by_source ? r.percentile_by_source[s] : null;
    return '<td class="n pcts">' + (v == null ? '—' : TFT.num(v, 1)) + '</td>';
  }
  function sortedVariants(list) {
    return list.slice().sort((a, b) => {
      const sa = a.sample_size == null ? -1 : a.sample_size;
      const sb = b.sample_size == null ? -1 : b.sample_size;
      return sb - sa;
    });
  }
  function caliberHTML(v) {
    const items = [
      ['地区', TFT.cn('region', v.region)],
      ['段位', v.tier == null ? '未提供' : TFT.cn('tier', v.tier)],
      ['时间窗', v.window == null ? '未提供' : TFT.cn('window', v.window)],
      ['补丁', v.patch || '未提供'],
      ['队列', TFT.cn('queue', v.queue)],
    ];
    if (v.cohort != null) items.push(['同队列', v.cohort]);
    return '<div class="v-caliber">' + items.map(([k, val]) =>
      '<span class="cal">' + k + ' <b>' + TFT.esc(val) + '</b></span>').join('') + '</div>';
  }
  function metricsHTML(v) {
    const m = v.metrics || {};
    const one = k => '<div class="metric ' + (m[k] == null ? 'null' : '') + '"><div class="k">' + TFT.metricName[k] + '</div><div class="v">' + TFT.esc(TFT.metricText(k, m[k])) + '</div></div>';
    const stars = (v.roster || []).every(u => u.star == null) ? '源未标星级' : '星级按平台展示';
    const adjLine = v.adj_avg_place != null
      ? '<div class="small" style="margin-top:4px" title="评分用贝叶斯平滑均名；上方平均名次仍为原站原始值">评分平滑均名：<b>' + TFT.esc(TFT.num(v.adj_avg_place, 3)) + '</b>' +
        (v.effective_n != null ? ' · 有效样本 n=' + TFT.esc(v.effective_n) : '') + '</div>'
      : '';
    return '<div class="metrics">' + one('avg_place') + one('top4_rate') + one('win_rate') + one('pick_rate') + '</div>' +
      '<div class="small" style="margin-top:6px">对局样本：<b>' + TFT.esc(TFT.sample(v.sample_size)) + '</b> · ' + TFT.esc(stars) + '</div>' + adjLine;
  }
  function hasArtifactItem(v) {
    const items = (TFT.data && TFT.data.catalog && TFT.data.catalog.items) || {};
    for (const u of (v.roster || [])) {
      for (const ir of (u.items_resolved || [])) {
        const rk = String(ir.raw_key || '');
        if (/artifact|ornn/i.test(rk)) return true;
        if (ir.raw_key && items[ir.raw_key] && items[ir.raw_key].type === 'aoen') return true;
        if (ir.equipId != null) {
          for (const it of Object.values(items)) {
            if (it && String(it.equipId) === String(ir.equipId) && it.type === 'aoen') return true;
          }
        }
      }
    }
    return false;
  }
  function situationalTags(v) {
    const rawReason = String(v.situational_reason || '').trim();
    const parts = rawReason ? [...new Set(rawReason.split('；').map(s => s.trim()).filter(Boolean))] : [];
    const tags = [];
    for (const p of parts) {
      let label = p;
      if (p === '英雄强化专属') label = '英雄强化专属';
      else if (p === '需特定转职') label = '需特定转职';
      else if (p === '神器限定') label = '神器限定';
      else if (p === '海克斯限定') label = '海克斯限定';
      else if (p === '神器/海克斯限定') label = hasArtifactItem(v) ? '神器限定' : '海克斯限定';
      else if (p === '原站默认隐藏' || /TFT Academy X/i.test(p) || /冷门/.test(p)) label = '原站冷门阵容';
      if (label && !tags.includes(label)) tags.push(label);
    }
    return tags.length ? tags : ['需满足特定条件'];
  }
  function variantCard(f, v) {
    const cn = v.name_cn || ((f.display_name || f.family_id) + ' · 分支构筑');
    const raw = TFT.compRaw(v.source_comp_name, v.name_cn);
    const miss = TFT.missingItemNames(v);
    const missHTML = miss.length ? '<div class="small" style="margin-top:6px;color:var(--danger)">图标缺失：' + miss.map(n => TFT.esc(n)).join('、') + '</div>' : '';
    const curated = v.curated_tier ? '<span class="flag curated" title="TFT Labs 人工字母梯度，不是段位">攻略梯队 ' + TFT.esc(v.curated_tier) + '</span>' : '';
    const special = v.is_situational
      ? situationalTags(v).map(t => '<span class="flag special_cond" title="需满足该前置条件">' + TFT.esc(t) + '</span>').join('')
      : '';
    const dupFlag = v.has_duplicate_units ? '<span class="flag dup_units" title="该阵容含同名重复棋子（如好事成双）；站位保留重复实例，导入码已自动去重">双同棋子</span>' : '';
    const flags = (v.flags || []).map(x => TFT.flagHTML(x, v)).join('');
    const traitHTML = (v.traits || []).length ? '<div class="traits">' + v.traits.map(t => '<span class="trait">' + TFT.esc(t.name || t.name_en || '羁绊') + ' <b>' + TFT.esc(t.count) + '</b></span>').join('') + '</div>' : '';
    const slink = TFT.sourceLinkMeta(v);
    return '<article class="variant-card' + (v.curated_tier ? ' curated' : '') + '" data-variant-id="' + TFT.esc(v.variant_id) + '">' +
      '<header class="v-head">' + TFT.sourceTag(v.source) +
        '<span class="v-name" title="' + TFT.esc(raw || cn) + '">' + TFT.esc(cn) + '</span>' +
        '<span class="v-id">' + TFT.esc(v.variant_id) + '</span>' + curated + special + dupFlag + flags +
        TFT.codeRowHTML(v, true) +
        (raw ? '<span class="orig-line">原名：' + TFT.esc(raw) + '</span>' : '') +
      '</header>' +
      '<div class="v-body"><div>' + caliberHTML(v) + TFT.boardHTML(v.roster, v.positioning) +
        traitHTML + TFT.augmentsHTML(f.family_id, v.variant_id) + missHTML + '</div>' +
      '<div>' + metricsHTML(v) +
        (slink ? '<a class="v-link" href="' + TFT.esc(slink.href) + '" target="_blank" rel="noopener noreferrer"' + (slink.title ? ' title="' + TFT.esc(slink.title) + '"' : '') + '>' + TFT.esc(slink.label) + '</a>' +
          (slink.note ? '<div class="small" style="margin-top:4px;color:var(--amber)">' + TFT.esc(slink.note) + '</div>' : '') : '') +
        '<div class="small" style="margin-top:6px">采集于 ' + TFT.esc(TFT.fmtTime(v.snapshot_at)) + '</div>' +
      '</div></div></article>';
  }
  function groupVariantsByRoster(list) {
    const order = ['datatft', 'opgg', 'metatft', 'tactics', 'tftlabs', 'lolchess', 'tftacademy'];
    const rank = s => { const i = order.indexOf(s); return i < 0 ? order.length : i; };
    const sorted = (list || []).slice().sort((a, b) => {
      const d = rank(a.source) - rank(b.source);
      if (d) return d;
      const sa = a.sample_size == null ? null : Number(a.sample_size);
      const sb = b.sample_size == null ? null : Number(b.sample_size);
      if (sa == null && sb == null) return 0;
      if (sa == null) return 1;
      if (sb == null) return -1;
      return sb - sa;
    });
    const groups = [];
    const hasDupRoster = (v) => {
      const keys = (v.roster || []).map(u => u.unit_key);
      return new Set(keys).size < keys.length;
    };
    for (const v of sorted) {
      const b = new Set((v.roster || []).map(u => u.unit_key));
      const bDup = hasDupRoster(v);
      let merged = false;
      for (const g of groups) {
        if (g.dup !== bDup) continue;
        const a = g.anchor;
        let inter = 0;
        for (const k of a) if (b.has(k)) inter++;
        const union = a.size + b.size - inter;
        if (inter / (union || 1) >= 0.78 || (inter / (Math.min(a.size, b.size) || 1) >= 0.875 && Math.abs(a.size - b.size) <= 1)) {
          g.items.push(v);
          merged = true;
          break;
        }
      }
      if (!merged) groups.push({ anchor: b, items: [v], dup: bDup });
    }
    return groups.map(g => g.items);
  }
  document.addEventListener('click', function (e) {
    const btn = e.target.closest ? e.target.closest('.board-tab[data-board-target]') : null;
    if (!btn) return;
    const card = btn.closest('.merged-card');
    if (!card) return;
    const target = btn.getAttribute('data-board-target');
    card.querySelectorAll('.board-tab[data-board-target]').forEach(b => b.classList.toggle('on', b === btn));
    card.querySelectorAll('[data-board-panel]').forEach(p => { p.hidden = p.getAttribute('data-board-panel') !== target; });
  });
  function mergedAugmentsHTML(f, group) {
    const map = new Map();
    for (const v of group) {
      for (const a of TFT.augmentsFor(f.family_id, v.variant_id) || []) {
        // 按规范化 hexId (a.key) 归并不同数据源对同一海克斯的异名推荐，展示统一中文名
        const key = a.key || a.name_cn || a.name;
        if (!key) continue;
        let e = map.get(key);
        if (!e) { e = { a, sources: new Set() }; map.set(key, e); }
        e.sources.add(v.source);
        if (!e.a.name_cn && a.name_cn) e.a = a;
        else if (!e.a.stage && a.stage) e.a = { ...e.a, stage: a.stage };
      }
    }
    const title = '<div class="aug-title">适配海克斯强化</div>';
    if (!map.size) return '<div class="aug-box">' + title + '<span class="aug-empty">源站暂未给出该阵容的海克斯推荐。</span></div>';
    const groups = new Map();
    for (const e of map.values()) {
      const k = e.a.class || '特殊';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    const order = ['经济', '装备', '战力', '羁绊', '英雄', '特殊'];
    const keys = [...order.filter(k => groups.has(k)), ...[...groups.keys()].filter(k => !order.includes(k))];
    const body = keys.map(k => '<div class="aug-group"><span class="aug-cls">' + TFT.esc(k) + '</span>' +
      groups.get(k).map(e => {
        const a = e.a;
        const shared = e.sources.size > 1;
        const srcLabel = shared ? '多平台共推' : TFT.sourceName([...e.sources][0]);
        const tip = [a.name, a.key, a.basis || 'curated'].filter(Boolean).join(' · ');
        return '<span class="aug' + (shared ? ' aug-shared' : '') + '" title="' + TFT.esc(tip) + '">' +
          TFT.esc(a.name_cn || '未映射强化') + (a.name_cn ? '' : '<span class="nz">待映射</span>') +
          (a.stage ? '<span class="st">' + TFT.esc(a.stage) + '</span>' : '') +
          '<span class="aug-src-tag">' + TFT.esc(srcLabel) + '</span></span>';
      }).join('') + '</div>').join('');
    return '<div class="aug-box">' + title + '<div class="aug-groups">' + body + '</div></div>';
  }
  function mergedVariantCard(f, group) {
    const primary = group[0];
    const sets = group.map(v => new Set((v.roster || []).map(u => u.unit_key)));
    const allExact = sets.every(s => s.size === sets[0].size && [...s].every(k => sets[0].has(k)));
    const hasCurated = group.some(v => v.curated_tier);
    const curatedV = group.find(v => v.curated_tier);
    const cnV = group.find(v => v.name_cn) || primary;
    const cn = cnV.name_cn || ((f.display_name || f.family_id) + ' · 分支构筑');
    const raws = [];
    for (const v of group) {
      const r = TFT.compRaw(v.source_comp_name, v.name_cn);
      if (r && !raws.includes(r)) raws.push(r);
    }
    const rawText = raws.join(' / ');
    const dupV = group.find(v => v.has_duplicate_units || v.team_code_note) || null;
    const codePrimary = (dupV && TFT.codeValid(dupV.team_code) ? dupV : null) || group.find(v => TFT.codeValid(v.team_code)) || primary;
    const dupNotes = [...new Set(group.map(v => v.team_code_note || (v.has_duplicate_units ? '该阵容含同名重复棋子（如好事成双），导入码已自动去重以兼容游戏粘贴' : '')).filter(Boolean))];
    const seenCodes = new Set([codePrimary.team_code]);
    const altCodes = [];
    for (const v of group) {
      if (v === codePrimary) continue;
      if (!TFT.codeValid(v.team_code) || v.team_code === codePrimary.team_code || seenCodes.has(v.team_code)) continue;
      seenCodes.add(v.team_code);
      altCodes.push('<div class="code-row compact"><button type="button" class="copy-code" data-copy-code="' + TFT.esc(v.team_code) + '" title="仅含英雄名单（不含装备/星级/站位），同阵容不同平台代码可能不同">复制 ' + TFT.esc(TFT.sourceName(v.source)) + ' 码</button></div>');
    }
    const mergedSitTags = [];
    for (const v of group) {
      if (!v.is_situational) continue;
      for (const t of situationalTags(v)) if (!mergedSitTags.includes(t)) mergedSitTags.push(t);
    }
    const mergedSpecial = mergedSitTags.map(t => '<span class="flag special_cond" title="需满足该前置条件">' + TFT.esc(t) + '</span>').join('');
    const head = '<header class="v-head">' +
      group.map(v => TFT.sourceTag(v.source)).join('') +
      '<span class="v-name" title="' + TFT.esc(rawText || cn) + '">' + TFT.esc(cn) + '</span>' +
      '<span class="flag curated" title="按棋子重合度自动合并同体系跨平台构筑">' + TFT.esc(allExact ? (group.length + ' 平台完全同阵') : (group.length + ' 平台核心一致')) + '</span>' +
      (curatedV ? '<span class="flag curated" title="人工攻略梯队，不是段位">攻略梯队 ' + TFT.esc(curatedV.curated_tier) + '</span>' : '') +
      mergedSpecial +
      (dupV ? '<span class="flag dup_units" title="该阵容含同名重复棋子（如好事成双）；站位保留重复实例，导入码已自动去重">双同棋子</span>' : '') +
      TFT.codeRowHTML(codePrimary, true) +
      dupNotes.filter(n => n !== codePrimary.team_code_note).map(n => '<span class="copy-note dup-note" title="' + TFT.esc(n) + '">' + TFT.esc(n) + '</span>').join('') +
      (altCodes.length ? '<div class="alt-codes">' + altCodes.join('') + '</div>' : '') +
      (rawText ? '<span class="orig-line">原站名：' + TFT.esc(rawText) + '</span>' : '') +
    '</header>';

    const dupPosV = dupV && dupV.positioning && dupV.positioning.units && dupV.positioning.units.length ? dupV : null;
    const hexV = dupPosV || group.find(v => v.positioning && v.positioning.units && v.positioning.units.length);
    // 同一张合并卡的六边形/平铺必须展示同一变体同一份 roster（含重复棋子），不能一边有重复/一边无重复
    const flatV = hexV || dupV || group.find(v => !(v.positioning && v.positioning.units && v.positioning.units.length)) || primary;
    let boardBlock;
    if (hexV) {
      boardBlock = '<div class="board-head-bar"><div class="board-switch">' +
        '<button type="button" class="board-tab on" data-board-target="hex">六边形站位</button>' +
        '<button type="button" class="board-tab" data-board-target="flat">棋子平铺</button>' +
        '</div></div>' +
        '<div data-board-panel="hex">' + TFT.hexBoardHTML(hexV.roster, hexV.positioning) + '</div>' +
        '<div data-board-panel="flat" hidden>' + TFT.boardHTML(flatV.roster, null) + '</div>';
    } else {
      boardBlock = TFT.boardHTML(flatV.roster, null);
    }

    let flexDiff = '';
    if (!allExact) {
      const core = new Set();
      for (const k of sets[0]) if (sets.every(s => s.has(k))) core.add(k);
      const diffParts = group.map((v, i) => {
        const extras = [...sets[i]].filter(k => !core.has(k));
        if (!extras.length) return '';
        const names = extras.map(k => {
          const u = (v.roster || []).find(x => x.unit_key === k);
          return (u && (u.name || u.unit_key)) || k;
        });
        return TFT.sourceName(v.source) + ' 额外 ' + names.join('、');
      }).filter(Boolean);
      flexDiff = '<div class="flex-diff"><span><b>构筑微调：</b>共同核心 ' + core.size + ' 枚棋子；' + TFT.esc(diffParts.join('；')) + '</span></div>';
    }

    const traitV = group.filter(v => (v.traits || []).length).sort((a, b) => (b.roster || []).length - (a.roster || []).length)[0];
    const traitHTML = traitV ? '<div class="traits">' + traitV.traits.map(t => '<span class="trait">' + TFT.esc(t.name || t.name_en || '羁绊') + ' <b>' + TFT.esc(t.count) + '</b></span>').join('') + '</div>' : '';

    const headers = ['平台', '平均名次', '前四率', '登顶率', '出场', '样本 / 参考'];
    const numOf = (v, k) => {
      const x = v.metrics ? v.metrics[k] : null;
      if (x == null) return null;
      const n = Number(x);
      return Number.isNaN(n) ? null : n;
    };
    const collect = k => group.map(v => numOf(v, k)).filter(x => x != null);
    const avgVals = collect('avg_place');
    const top4Vals = collect('top4_rate');
    const winVals = collect('win_rate');
    const bestAvg = avgVals.length >= 2 ? Math.min(...avgVals) : null;
    const bestTop4 = top4Vals.length >= 2 ? Math.max(...top4Vals) : null;
    const bestWin = winVals.length >= 2 ? Math.max(...winVals) : null;
    const metricTd = (val, best, pct) => {
      if (val == null) return '<td>—</td>';
      const cls = best != null && val === best ? ' class="best"' : '';
      return '<td' + cls + '>' + TFT.esc(pct ? TFT.pct(val, 1) : TFT.num(val, 2)) + '</td>';
    };
    const rowsHTML = group.map(v => {
      const caliber = [
        TFT.cn('region', v.region),
        v.tier == null ? '段位未提供' : TFT.cn('tier', v.tier),
        v.patch || '补丁未提供',
      ].join(' · ');
      const slink = TFT.sourceLinkMeta(v);
      const link = slink ? ' <a href="' + TFT.esc(slink.href) + '" target="_blank" rel="noopener noreferrer" title="' + TFT.esc([caliber, slink.title].filter(Boolean).join(' · ')) + '">' + TFT.esc(slink.shortLabel) + '</a>' : '';
      const avgVal = numOf(v, 'avg_place');
      const avgCell = ['tftlabs', 'lolchess', 'tftacademy'].includes(v.source)
        ? '<td>攻略梯队 ' + TFT.esc(v.curated_tier || '—') + '</td>'
        : metricTd(avgVal, bestAvg, false);
      return '<tr>' +
        '<td>' + TFT.sourceTag(v.source) + link + '</td>' +
        avgCell +
        metricTd(numOf(v, 'top4_rate'), bestTop4, true) +
        metricTd(numOf(v, 'win_rate'), bestWin, true) +
        metricTd(numOf(v, 'pick_rate'), null, true) +
        '<td>' + TFT.esc(TFT.sample(v.sample_size)) + '</td>' +
      '</tr>';
    }).join('');
    const cmpTable = '<div class="src-cmp-wrap"><table class="src-cmp-table">' +
      '<thead><tr>' + headers.map(h => '<th>' + TFT.esc(h) + '</th>').join('') + '</tr></thead>' +
      '<tbody>' + rowsHTML + '</tbody></table></div>';

    const unitKeys = [];
    const seenUnits = new Set();
    for (const v of [primary, ...group.filter(x => x !== primary)]) {
      for (const u of v.roster || []) {
        const k = u.unit_key || u.name;
        if (!k || seenUnits.has(k)) continue;
        seenUnits.add(k);
        unitKeys.push(k);
      }
    }
    const itemHTML = slots => '<span class="ed-items">' + slots.map(it => {
      const label = it.name + (it.raw && it.raw !== it.name ? '（' + it.raw + '）' : '');
      if (it.ok) return '<span class="itemico" title="' + TFT.esc(label) + '"><img src="' + TFT.esc(it.src) + '" alt="' + TFT.esc(it.name) + '" width="18" height="18" loading="lazy" decoding="async" data-fb="?" data-fb-class="itemico ph"></span>';
      return '<span class="itemtxt" title="' + TFT.esc(label + (it.reason ? ' — ' + it.reason : '')) + '">' + TFT.esc(it.name) + '</span>';
    }).join('') + '</span>';
    const equipRows = [];
    for (const key of unitKeys) {
      let refU = null;
      const givers = [];
      for (const v of group) {
        const u = (v.roster || []).find(x => (x.unit_key || x.name) === key);
        if (!u) continue;
        if (!refU) refU = u;
        const slots = TFT.itemSlots(u);
        if (!slots.length) continue;
        const sig = slots.map(it => String(it.name || it.raw || '').trim().toLowerCase()).sort().join('|');
        givers.push({ v, slots, sig });
      }
      if (!givers.length || !refU) continue;
      const info = TFT.unitInfo(refU);
      const hero = '<img class="ed-hero c' + (info.cost || 0) + '" src="' + TFT.esc(info.src || '') + '" alt="' + TFT.esc(info.name) + '" width="22" height="22" loading="lazy" decoding="async" data-fb="' + TFT.esc(String(info.name || '').slice(0, 1)) + '" data-fb-class="ph">';
      const unitHref = TFT.unitItemsHref(refU);
      const unitHTML = unitHref
        ? '<a class="ed-unit" href="' + TFT.esc(unitHref) + '" data-unit-key="' + TFT.esc(refU.unit_key) + '" title="' + TFT.esc(info.name + '（' + refU.unit_key + '）· 查看棋子装备') + '">' + hero + TFT.esc(info.name) + '</a>'
        : '<span class="ed-unit">' + hero + TFT.esc(info.name) + '</span>';
      const same = givers.length === 1 || givers.every(g => g.sig === givers[0].sig);
      if (same) {
        equipRows.push('<div class="equip-diff-row">' + unitHTML +
          '<div class="ed-builds"><span class="ed-same">' + TFT.esc(givers.length > 1 ? '各平台一致' : TFT.sourceName(givers[0].v.source) + ' 推荐') + '</span>' +
          itemHTML(givers[0].slots) + '</div></div>');
      } else {
        equipRows.push('<div class="equip-diff-row">' + unitHTML +
          '<div class="ed-builds">' + givers.map(g =>
            '<span class="ed-src-build">' + TFT.sourceTag(g.v.source) + itemHTML(g.slots) + '</span>').join('') + '</div></div>');
      }
    }
    const equipBox = equipRows.length
      ? '<div class="equip-diff"><div class="equip-diff-title"><span>各平台出装对比</span></div>' + equipRows.join('') + '</div>'
      : '';

    return '<article class="variant-card merged-card' + (hasCurated ? ' curated' : '') + '" data-variant-id="' + TFT.esc(primary.variant_id) + '">' +
      head +
      '<div class="mc-body">' +
        '<div class="mc-board-col">' + boardBlock + flexDiff + traitHTML + '</div>' +
        '<div class="mc-data-col">' + cmpTable + equipBox + mergedAugmentsHTML(f, group) + '</div>' +
      '</div></article>';
  }
  function familyDetails(f) {
    const vs = sortedVariants(f.variants || []);
    const groups = groupVariantsByRoster(vs);
    return '<div class="detail-note"><b>' + TFT.esc(f.display_name) + '</b><span class="small">' + vs.length + ' 平台 · ' + groups.length + ' 套构筑</span></div>' +
      '<div class="variant-list">' + groups.map(g => g.length >= 2 ? mergedVariantCard(f, g) : variantCard(f, g[0])).join('') + '</div>';
  }

  function renderConsensus() {
    const { cons, fam, famById } = S;
    window.__tftPage.rankedRows = cons.ranking.length;
    const state = { q: '', chip: 'all', tier: 'all', cost: 'all', sort: 'score' };

    const tierCounts = { S: 0, A: 0, B: 0, C: 0, D: 0 };
    for (const r of cons.ranking) {
      const t = TFT.tierOf(r.consensus_score);
      if (t in tierCounts) tierCounts[t]++;
    }
    if (has('tier-chips')) {
      el('tier-chips').innerHTML = '<span class="tier-lbl">评级筛选</span>' +
        '<button type="button" class="chip on" data-tier="all">全部 ' + cons.ranking.length + '</button>' +
        ['S', 'A', 'B', 'C', 'D'].map(t =>
          '<button type="button" class="chip" data-tier="' + t + '"><span class="tier ' + t + '">' + t + '</span>' + t + ' 级 (' + tierCounts[t] + ')</button>'
        ).join('');
      el('tier-chips').addEventListener('click', e => {
        const b = e.target.closest('.chip');
        if (!b) return;
        state.tier = b.dataset.tier;
        el('tier-chips').querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b));
        renderRows();
      });
    }

    const chips = [
      ['all', '全部 ' + cons.ranking.length],
      ['multi', '多平台共推 ≥2'],
      ['highdiv', '各平台争议大'],
      ['single', '单平台推荐'],
    ];
    el('chips').innerHTML = chips.map(([k, label]) =>
      '<button type="button" class="chip' + (k === 'all' ? ' on' : '') + '" data-chip="' + k + '">' + TFT.esc(label) + '</button>').join('');
    const costs = [...new Set((fam.families || []).map(f => f.carry && f.carry.cost).filter(c => c != null))].sort((a, b) => a - b);
    el('cost').innerHTML = '<option value="all">全部费用</option>' + costs.map(c => '<option value="' + c + '">' + c + ' 费</option>').join('');

    function filtered() {
      let list = cons.ranking.slice();
      const q = state.q.trim().toLowerCase();
      if (q) list = list.filter(r => {
        const f = famById.get(r.family_id);
        const carry = f && f.carry ? (f.carry.name || '') : '';
        return (r.display_name || '').toLowerCase().includes(q) ||
          (r.family_id || '').toLowerCase().includes(q) || carry.toLowerCase().includes(q);
      });
      if (state.chip === 'multi') list = list.filter(r => r.n_sources >= 2);
      else if (state.chip === 'highdiv') list = list.filter(r => (r.divergence || 0) >= 25);
      else if (state.chip === 'single') list = list.filter(r => r.n_sources === 1);
      if (state.tier !== 'all') list = list.filter(r => TFT.tierOf(r.consensus_score) === state.tier);
      if (state.cost !== 'all') list = list.filter(r => {
        const f = famById.get(r.family_id);
        return f && f.carry && String(f.carry.cost) === state.cost;
      });
      const pct = (r, s) => (r.percentile_by_source && r.percentile_by_source[s] != null) ? r.percentile_by_source[s] : -1;
      const key = {
        score: r => -(r.consensus_score || 0),
        div: r => -(r.divergence || 0),
        src: r => -r.n_sources,
        datatft: r => -pct(r, 'datatft'),
        tactics: r => -pct(r, 'tactics'),
        opgg: r => -pct(r, 'opgg'),
        metatft: r => -pct(r, 'metatft'),
      }[state.sort];
      return list.sort((a, b) => key(a) - key(b) || a.rank - b.rank);
    }

    function rowHTML(r) {
      const f = famById.get(r.family_id);
      const n = f ? (f.variants || []).length : 0;
      const carry = f && f.carry;
      const cost = carry && carry.cost != null ? carry.cost : 0;
      const avatar = carry && carry.icon
        ? '<span class="carry-wrap c' + cost + '"><img class="carry-ico" src="' + TFT.esc(carry.icon) + '" alt="' + TFT.esc(carry.name) + '" loading="lazy" decoding="async" data-fb="' + TFT.esc(String(carry.name || '').slice(0, 1)) + '" data-fb-class="carry-ico ph"></span>'
        : '<span class="carry-wrap c' + cost + '"><span class="carry-ico ph">?</span></span>';
      const divCell = r.n_sources > 1
        ? '<b class="mono">' + TFT.num(r.divergence, 1) + '</b><div class="fam-sub">' + TFT.esc(TFT.sourceName(r.divergence_min_source)) + ' ' + TFT.num(r.percentile_by_source[r.divergence_min_source], 1) + ' → ' + TFT.esc(TFT.sourceName(r.divergence_max_source)) + ' ' + TFT.num(r.percentile_by_source[r.divergence_max_source], 1) + '</div>'
        : '<span class="fam-sub">0 · 仅单平台</span>';
      const flags = (r.flags || []).filter(x => x !== 'situational').map(x => TFT.flagHTML(x, r)).join('');
      const patchList = Object.entries(r.patches_by_source || {});
      const patchVals = [...new Set(patchList.map(([, p]) => p))];
      const patchBadge = patchVals.length > 1
        ? '<span class="flag patch_mismatch" title="补丁：' + TFT.esc(patchList.map(([s, p]) => TFT.sourceName(s) + ' ' + p).join(' · ')) + '（仅客观提示，不扣分、不剔除）">' + TFT.esc(patchVals.join('/')) + '</span>' : '';
      const calTitle = '数据环境：' + TFT.localizeEnum(r.caliber_note || '未提供');
      const calBadges = '<span class="cal-badges" title="' + TFT.esc(calTitle) + '">' +
        Object.keys(r.percentile_by_source || {}).filter(s => r.percentile_by_source[s] != null).map(s => '<span class="src-tag ' + TFT.esc(s) + '">' + TFT.esc(TFT.sourceName(s).split('.')[0]) + '</span>').join('') + '</span>';
      const tier = TFT.tierOf(r.consensus_score);
      const score = '<span class="score-cell"><span class="tier ' + tier + '" title="按综合强度自动分档：S≥80 A≥60 B≥40 C≥20 D<20">' + tier + '</span><b class="mono">' + TFT.num(r.consensus_score, 1) + '</b></span>' +
        '<span class="scorebar"><i style="width:' + Math.max(2, Math.min(100, r.consensus_score || 0)) + '%"></i></span>';
      const specialBadge = r.is_situational
        ? '<span class="flag special_cond" title="' + TFT.esc(r.situational_reason || '需满足特定前置条件') + '">特殊条件</span>'
        : '';
      return '<tr class="fam-row" id="f-' + TFT.esc(r.family_id) + '" data-fid="' + TFT.esc(r.family_id) + '" tabindex="0" role="button" aria-expanded="false">' +
        '<td class="rank">' + TFT.esc(r.rank) + '</td>' +
        '<td><div class="carry-cell">' + avatar + '<div><span class="famname">' + TFT.esc(r.display_name) + '</span>' +
          '<div class="fam-sub">' + TFT.esc(r.family_id) + (carry && carry.cost ? ' · ' + TFT.esc(carry.cost) + ' 费' : '') + specialBadge + '</div></div></div></td>' +
        '<td class="n">' + score + '</td>' +
        '<td>' + divCell + '</td>' +
        '<td class="c mono">' + TFT.esc(r.n_sources) + '</td>' +
        pctCell(r, 'datatft') + pctCell(r, 'tactics') + pctCell(r, 'opgg') + pctCell(r, 'metatft') +
        '<td>' + flags + patchBadge + calBadges + '</td>' +
        '<td class="c"><span class="expander"><span class="tri">▶</span>' + n + ' 平台</span></td>' +
      '</tr>' +
      '<tr class="detail-row" data-fid="' + TFT.esc(r.family_id) + '" hidden><td colspan="11"><div class="detail-wrap" data-detail="' + TFT.esc(r.family_id) + '"></div></td></tr>';
    }

    function renderRows() {
      const list = filtered();
      el('rank-body').innerHTML = list.map(rowHTML).join('') ||
        '<tr><td colspan="11"><div class="empty">没有符合筛选条件的阵容，清空搜索或切回「全部」试试。</div></td></tr>';
      el('rank-count').textContent = '显示 ' + list.length + ' / ' + cons.ranking.length + ' 行';
      window.__tftPage.rankedShown = list.length;
    }

    el('q').addEventListener('input', TFT.debounce(() => { state.q = el('q').value; renderRows(); }, 120));
    el('chips').addEventListener('click', e => {
      const b = e.target.closest('.chip');
      if (!b) return;
      state.chip = b.dataset.chip;
      el('chips').querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b));
      renderRows();
    });
    el('cost').addEventListener('change', () => { state.cost = el('cost').value; renderRows(); });
    el('sort').addEventListener('change', () => { state.sort = el('sort').value; renderRows(); });

    el('rank-body').addEventListener('click', e => {
      const tr = e.target.closest('tr.fam-row');
      if (tr) toggleFamily(tr);
    });
    el('rank-body').addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const tr = e.target.closest('tr.fam-row');
      if (!tr) return;
      e.preventDefault();
      toggleFamily(tr);
    });

    async function toggleFamily(tr) {
      const detail = tr.nextElementSibling;
      const open = !tr.classList.contains('open');
      tr.classList.toggle('open', open);
      tr.setAttribute('aria-expanded', String(open));
      if (detail) detail.hidden = !open;
      if (!open || !detail) return;
      const wrap = detail.querySelector('[data-detail]');
      if (!wrap || wrap.dataset.loaded) return;
      wrap.innerHTML = '<div class="small">正在加载这套阵容的详细站位与各平台数据…</div>';
      try {
        await TFT.ensure(['catalog', 'augments']);
        const fid = tr.dataset.fid;
        const det = await TFT.loadFamilyDetail(fid);
        const meta = famById.get(fid) || det.family || { family_id: fid };
        wrap.innerHTML = familyDetails(Object.assign({}, meta, { variants: det.variants || [] }));
        wrap.dataset.loaded = '1';
      } catch (err) {
        wrap.innerHTML = '<div class="small" style="color:var(--danger)">阵容详情加载失败：' + TFT.esc(err.message) + '</div>';
      }
    }
    window.__tfToggleFamily = toggleFamily;
    window.__tfResetFilters = function () {
      state.q = ''; state.chip = 'all'; state.tier = 'all'; state.cost = 'all'; state.sort = 'score';
      el('q').value = '';
      el('cost').value = 'all';
      el('sort').value = 'score';
      el('chips').querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x.dataset.chip === 'all'));
      if (has('tier-chips')) el('tier-chips').querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x.dataset.tier === 'all'));
      renderRows();
    };

    renderRows();
    renderExcluded();
  }

  function renderExcluded() {
    const { cons, fam, famById, rankedIds } = S;
    const low = cons.excluded_low_sample || [];
    const anom = cons.excluded_anomaly || [];
    const lowFamilies = new Set(low.map(x => x.family_id));
    const lowIncluded = new Set(low.filter(x => x.family_included).map(x => x.family_id));
    const lowNotIncluded = new Set(low.filter(x => !x.family_included).map(x => x.family_id));
    const recon = (cons.counts && cons.counts.reconciliation) || {};

    el('excluded-title').textContent = '样本偏少或暂未入榜的分支（小样本 ' + low.length + ' 条 · 异常波动 ' + anom.length + ' 条）';
    const affectedFids = [...new Set(low.concat(anom).map(x => x.family_id))];
    const affectedLinks = affectedFids.map(fid => {
      const f = famById.get(fid);
      const label = (f && f.display_name) || fid;
      return '<a class="v-link" href="' + (rankedIds.has(fid) ? '#f-' : '#u-') + TFT.esc(fid) + '">' + TFT.esc(label) + '</a>';
    }).join(' · ');
    el('excluded-sum').innerHTML =
      '<div class="warnbox"><b>小样本分支 · ' + low.length + ' 条</b>：这些分支因为对局样本偏少，暂不参与综合评分，涉及 ' + lowFamilies.size +
      ' 套阵容；其中 ' + lowIncluded.size + ' 套另有合格版本仍在主榜，' + lowNotIncluded.size + ' 套暂时未上榜。下方列出的是具体分支，不是 ' + low.length +
      ' 套阵容全部落榜；每条都保留了原棋盘与出场份额。</div>' +
      (anom.length ? '<div class="warnbox"><b>异常波动分支 · ' + anom.length + ' 条</b>：数据波动超出正常范围，同样不参与评分排名；对应阵容若没有其他合格版本，就会暂时离开主榜。</div>' : '') +
      '<div class="small">特殊条件阵容（英雄强化 / 特定转职 / 神器 / 情境限定）不在此排除列表：保留在主榜并按贝叶斯平滑与多平台置信收缩自然落位，名称下方带「特殊条件」徽章。</div>' +
      (affectedLinks ? '<div class="small">涉及阵容：' + affectedLinks + '</div>' : '');

    const KIND_LABEL = { low_sample: '小样本', anomaly: '异常' };
    const KIND_CLASS = { low_sample: 'low_sample', anomaly: 'anomaly' };
    function famStatusFlag(included, kind) {
      if (included) return '<span class="flag ghost" title="该家族还有合格变体进入共识榜，这条被排除的只是变体">该家族仍在榜</span>';
      return '<span class="flag ' + (KIND_CLASS[kind] || 'low_sample') + '" title="该家族没有其他合格变体进入共识榜">该家族因此未上榜</span>';
    }
    function excludedCards(list, kind, vMap) {
      return list.map(x => {
        const v = vMap.get(x.variant_id) || null;
        const cn = (v && v.name_cn) || x.display_name;
        const raw = v ? TFT.compRaw(v.source_comp_name, v.name_cn) : '';
        return '<div class="sbs-card excl-card">' +
          '<div class="sbs-head"><span class="flag ' + (KIND_CLASS[kind] || 'low_sample') + '">' + (KIND_LABEL[kind] || '小样本') + '</span>' +
          '<b>' + TFT.esc(x.display_name) + '</b><span class="small">' + TFT.esc(x.family_id) + ' · ' + TFT.esc(x.variant_id) + ' · ' + TFT.esc(TFT.sourceName(x.source)) + '</span>' +
          famStatusFlag(x.family_included, kind) + '</div>' +
          '<div class="small">阵容：<span title="' + TFT.esc(raw) + '">' + TFT.esc(cn) + '</span> · 样本 ' + TFT.esc(TFT.sample(x.sample_size)) +
          ' · 平均名次 ' + TFT.esc(TFT.num(x.avg_place, 2)) + ' · 登场份额 ' + TFT.esc(x.pick_rate == null ? '未提供' : TFT.pct(x.pick_rate, 2)) + '</div>' +
          (v ? TFT.boardHTML(v.roster, v.positioning) : '<div class="small">该变体棋盘详情未取到（如实留空）</div>') +
          TFT.codeRowHTML(v) +
          '<a class="v-link" href="' + (rankedIds.has(x.family_id) ? '#f-' : '#u-') + TFT.esc(x.family_id) + '">' + (rankedIds.has(x.family_id) ? '跳到家族行' : '跳到未上榜家族') + ' · ' + TFT.esc(x.display_name) + '</a>' +
          '</div>';
      }).join('');
    }
    async function loadVariantMap(fids) {
      const vMap = new Map();
      await Promise.all(fids.map(async fid => {
        try { const det = await TFT.loadFamilyDetail(fid); for (const v of det.variants || []) vMap.set(v.variant_id, v); } catch (err) {}
      }));
      return vMap;
    }
    let exclLoaded = false;
    el('excluded-box').addEventListener('toggle', async function () {
      if (!this.open || exclLoaded) return;
      exclLoaded = true;
      const list = el('excluded-list');
      list.innerHTML = '<div class="small">正在加载排除变体的棋盘…</div>';
      try {
        await TFT.ensure(['catalog', 'augments']);
        const fids = [...new Set(low.concat(anom).map(x => x.family_id))];
        const vMap = await loadVariantMap(fids);
        list.innerHTML = '<div class="excl-grid">' + excludedCards(low, 'low_sample', vMap) + excludedCards(anom, 'anomaly', vMap) + '</div>';
      } catch (err) {
        list.innerHTML = '<div class="small" style="color:var(--danger)">排除变体棋盘加载失败：' + TFT.esc(err.message) + '</div>';
      }
    });

    const curatedIds = new Set((cons.excluded_no_metrics || []).map(x => x.family_id));
    const anomalyIds = new Set(anom.map(x => x.family_id));
    const unranked = (fam.families || []).filter(f => !rankedIds.has(f.family_id));
    const unrankedReasonKey = f => anomalyIds.has(f.family_id) ? 'anomaly'
      : curatedIds.has(f.family_id) ? 'curated' : 'low_sample';
    const unrankedCounts = { anomaly: 0, curated: 0, low_sample: 0 };
    for (const f of unranked) unrankedCounts[unrankedReasonKey(f)]++;
    el('unranked-title').textContent = '暂未进入主榜的阵容（' + unranked.length + ' 套）';
    el('unranked-note').textContent = '下面这 ' + unranked.length + ' 套阵容暂时没有进入主榜，原因各不相同：仅有小样本分支的 ' + unrankedCounts.low_sample +
      ' 套、仅有异常波动分支的 ' + unrankedCounts.anomaly + ' 套，以及来自纯攻略平台（TFT Labs / LoLCHESS / TFT Academy）、暂无胜率与出场份额数据的 ' + unrankedCounts.curated +
      ' 套（三类互不重复，与主榜合计 ' + recon.families_total + ' 套）。所有原始变体都保留下来，展开即可查看完整站位。';
    el('unranked-list').innerHTML = unranked.length ? unranked.map(f => {
      const rk = unrankedReasonKey(f);
      const reason = rk === 'anomaly' ? '<span class="flag anomaly">仅异常变体</span>'
        : rk === 'curated' ? '<span class="flag ghost">攻略精选 · 无战绩</span>'
        : '<span class="flag low_sample">仅小样本变体</span>';
      return '<details class="box" id="u-' + TFT.esc(f.family_id) + '" data-unranked-id="' + TFT.esc(f.family_id) + '"><summary><span class="tri">▶</span>' + TFT.esc(f.display_name) + ' ' + reason +
        ' <span class="small">' + TFT.esc(f.family_id) + ' · ' + (f.variants || []).length + ' 个变体 · 来源 ' + TFT.esc((f.sources || []).map(s => TFT.sourceName(s)).join(' / ')) + '</span></summary>' +
        '<div class="inner"><div class="variant-list" data-unranked-detail><div class="small">展开后加载棋盘…</div></div></div></details>';
    }).join('') : '<div class="small">无</div>';
    el('unranked-list').querySelectorAll('details[data-unranked-id]').forEach(d => {
      d.addEventListener('toggle', async () => {
        if (!d.open || d.dataset.loaded) return;
        const fid = d.dataset.unrankedId;
        const wrap = d.querySelector('[data-unranked-detail]');
        wrap.innerHTML = '<div class="small">正在加载该家族棋盘…</div>';
        try {
          await TFT.ensure(['catalog', 'augments']);
          const det = await TFT.loadFamilyDetail(fid);
          const meta = famById.get(fid) || det.family || { family_id: fid };
          const metaWithId = Object.assign({}, meta, { family_id: fid });
          wrap.innerHTML = groupVariantsByRoster(sortedVariants(det.variants || [])).map(g =>
            g.length >= 2 ? mergedVariantCard(metaWithId, g) : variantCard(metaWithId, g[0])).join('');
          d.dataset.loaded = '1';
        } catch (err) {
          wrap.innerHTML = '<div class="small" style="color:var(--danger)">棋盘加载失败：' + TFT.esc(err.message) + '</div>';
        }
      });
    });

    const uncList = fam.unclassified || [];
    const REASON_CN = {
      carry_missing: '无法确定主 C', trait_unmapped: '羁绊未映射', unit_unmapped: '棋子未映射',
      item_unmapped: '装备未映射', low_confidence: '低置信映射',
    };
    el('unclassified-title').textContent = '暂未归类的单套攻略（' + uncList.length + ' 条）';
    el('unclassified-list').innerHTML = uncList.length ? uncList.map(u => {
      const flags = (u.flags || []).map(x => TFT.flagHTML(x, u)).join('') || '<span class="flag unclassified">未归类</span>';
      const raw = TFT.compRaw(u.source_comp_name, u.name_cn);
      return '<details class="sbs-card" id="unc-' + TFT.esc(u.variant_id) + '" data-unclassified-id="' + TFT.esc(u.variant_id) + '"><summary class="sbs-head" style="cursor:pointer;list-style:none">' +
        TFT.sourceTag(u.source) + '<b title="' + TFT.esc(raw) + '">' + TFT.esc(TFT.compLabelPartial(u.source_comp_name, u.name_cn, u.name_cn_partial)) + '</b>' + flags +
        '<span class="small">' + TFT.esc(u.variant_id) + ' · 展开棋盘</span></summary>' +
        '<div class="small">原因：' + TFT.esc(REASON_CN[u.reason] || '源未给可确定的主 C 或对不上任何家族；保留原棋盘，不猜主 C、不硬合并。') + '</div>' +
        '<div data-unc-detail><div class="small">展开后加载棋盘…</div></div></details>';
    }).join('') : '<div class="small">无</div>';
    el('unclassified-list').querySelectorAll('details[data-unclassified-id]').forEach(d => {
      d.addEventListener('toggle', async () => {
        if (!d.open || d.dataset.loaded) return;
        const id = d.dataset.unclassifiedId;
        const wrap = d.querySelector('[data-unc-detail]');
        wrap.innerHTML = '<div class="small">正在加载棋盘…</div>';
        try {
          await TFT.ensure(['catalog', 'augments']);
          let u = null;
          try { const det = await TFT.loadFamilyDetail('UNCLASSIFIED'); u = (det.variants || []).find(v => v.variant_id === id); } catch (err) {}
          if (!u) { await TFT.ensure(['families']); u = (TFT.data.families.unclassified || []).find(x => x.variant_id === id); }
          if (!u || !u.roster) throw new Error('未找到该变体棋盘');
          const uslink = TFT.sourceLinkMeta(u);
          wrap.innerHTML = TFT.boardHTML(u.roster, u.positioning) + TFT.augmentsHTML('UNCLASSIFIED', u.variant_id) +
            (uslink ? '<a class="v-link" href="' + TFT.esc(uslink.href) + '" target="_blank" rel="noopener noreferrer"' + (uslink.title ? ' title="' + TFT.esc(uslink.title) + '"' : '') + '>' + TFT.esc(uslink.label) + '</a>' : '');
          d.dataset.loaded = '1';
        } catch (err) {
          wrap.innerHTML = '<div class="small" style="color:var(--danger)">棋盘加载失败：' + TFT.esc(err.message) + '</div>';
        }
      });
    });
  }

  /* 跨页 hash：#f- 主榜行 / #u- 未上榜家族 / #unc- 未归类单套：自动展开并校准滚动；被筛掉时先清筛选 */
  function handleHash() {
    let h = location.hash;
    if (/^#[Ff]\d{3,}$/.test(h)) h = '#f-' + h.slice(1).toUpperCase();
    if (!/^#(f-|u-|unc-)/.test(h)) return;
    const run = async () => {
      const id = h.slice(1);
      const tb = document.querySelector('.topbar');
      const openDetailsAndScroll = async (boxId, targetId) => {
        const box = document.getElementById(boxId);
        if (box) box.open = true;
        const target = document.getElementById(targetId);
        if (!target) return;
        if (target.tagName === 'DETAILS' && !target.open) target.open = true;
        const t0 = Date.now();
        while (target.tagName === 'DETAILS' && !target.dataset.loaded && Date.now() - t0 < 12000) {
          await new Promise(r => setTimeout(r, 60));
        }
        const scrollToTarget = () => {
          const tb2 = document.querySelector('.topbar');
          const off = (tb2 ? tb2.getBoundingClientRect().height : 0) + 10;
          window.scrollTo({ top: Math.max(0, target.getBoundingClientRect().top + window.scrollY - off), behavior: 'instant' });
        };
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        scrollToTarget();
        // content-visibility 展开后列表高度会变化，稍后再校准一次落点
        await new Promise(r => setTimeout(r, 450));
        scrollToTarget();
      };
      if (/^unc-/.test(id)) return openDetailsAndScroll('unclassified-box', id);
      const fid = id.slice(2);
      const fId = 'f-' + fid;
      if (S.rankedIds.has(fid) || document.getElementById(fId)) {
        let tr = document.getElementById(fId);
        if (!tr) {
          if (window.__tfResetFilters) window.__tfResetFilters();
          tr = document.getElementById(fId);
        }
        if (!tr || !tr.classList.contains('fam-row')) return;
        try {
          if (!tr.classList.contains('open')) await window.__tfToggleFamily(tr);
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          const th = document.querySelector('#rank-table thead th');
          const offset = (tb ? tb.getBoundingClientRect().height : 0) + (th ? th.getBoundingClientRect().height : 0) + 10;
          window.scrollTo(0, Math.max(0, tr.getBoundingClientRect().top + window.scrollY - offset));
        } catch (e) {}
        return;
      }
      return openDetailsAndScroll('unranked-box', 'u-' + fid);
    };
    setTimeout(run, 60);
  }

  /* ================= 跨服差异（diff） ================= */
  function renderDiff() {
    const { div } = S;
    const pairs = div.pairs || [];
    const sbs = div.side_by_side || [];
    const regions = ((div.counts || {}).regions || []).slice().sort((a, b) => b.total_boards - a.total_boards);
    const statsByRegion = new Map(((div.counts || {}).region_stats || []).map(r => [r.region, r]));
    const smallSet = new Set((div.counts || {}).low_sample_regions || []);
    const excludedSet = new Set((div.counts || {}).excluded_regions || []);
    const byRegionCount = (div.counts || {}).pairs_by_region || {};
    const mainPairs = pairs.filter(p => !smallSet.has(p.b.region) && !excludedSet.has(p.b.region));

    const p0 = pairs[0];
    if (p0 && has('diff-caliber-strip')) {
      const a = p0.a;
      el('diff-caliber-strip').innerHTML = '<b>对比基准</b>：' + TFT.esc(TFT.sourceName(a.source)) + ' · ' + TFT.esc(a.tier == null ? '段位未提供' : TFT.cn('tier', a.tier)) + ' · ' + TFT.esc(a.window == null ? '时间窗未提供' : TFT.cn('window', a.window)) + ' · ' + TFT.esc(TFT.cn('queue', a.queue)) + '（' + TFT.esc(a.patch_family || '19.1') + '）';
    }

    const regionSel = el('region');
    const opts = [
      ['main', '全部主力大区（' + mainPairs.length + ' 条）'],
      ['all', '全部地区（含小样本区，' + pairs.length + ' 条）'],
    ];
    for (const r of regions) {
      const tag = excludedSet.has(r.region) ? '（已略过：对局过少）' : (smallSet.has(r.region) ? '（小样本区）' : '');
      opts.push([r.region, TFT.cn('region', r.region) + ' · ' + Number(r.total_boards).toLocaleString('zh-CN') + ' 局' + tag]);
    }
    regionSel.innerHTML = opts.map(([v, l], i) => '<option value="' + TFT.esc(v) + '"' + (i === 0 ? ' selected' : '') + '>' + TFT.esc(l) + '</option>').join('');

    const state = { metric: el('metric').value, q: '', dir: 'all', shown: 40 };
    const PAGE = 40;
    const fmtAbs = (k, v) => k === 'avg_place' ? TFT.num(v, 2) : TFT.pct(v, 2);
    const fmtDelta = (k, v) => TFT.signed(v, TFT.deltaUnit(k), 2);
    const isUp = (k, d) => k === 'avg_place' ? d < 0 : d > 0;

    function currentList() {
      const sel = regionSel.value;
      let list;
      if (sel === 'all') list = pairs.slice();
      else if (sel === 'main') list = mainPairs.slice();
      else list = pairs.filter(p => p.b.region === sel);
      const q = state.q.trim().toLowerCase();
      if (q) list = list.filter(p => (p.display_name || '').toLowerCase().includes(q) ||
        (p.family_id || '').toLowerCase().includes(q) || TFT.cn('region', p.b.region).toLowerCase().includes(q));
      if (state.dir !== 'all') list = list.filter(p => {
        const d = p.delta[state.metric];
        if (d == null || d === 0) return false;
        return state.dir === 'up' ? isUp(state.metric, d) : !isUp(state.metric, d);
      });
      list.sort((x, y) => {
        const a = x.delta[state.metric], b = y.delta[state.metric];
        return (a == null ? -Infinity : a) - (b == null ? -Infinity : b);
      });
      return list;
    }

    function compLine(label, x) {
      const v = TFT.variantForSide(x);
      const cn = (v && v.name_cn) || '';
      const raw = v ? TFT.compRaw(v.source_comp_name, v.name_cn) : (x.source_comp_name || '');
      const cal = [TFT.sourceName(x.source), TFT.cn('region', x.region),
        x.tier == null ? '段位未提供' : TFT.cn('tier', x.tier),
        x.window == null ? '时间窗未提供' : TFT.cn('window', x.window),
        x.queue == null ? '队列未提供' : TFT.cn('queue', x.queue),
        '补丁 ' + (x.patch || '未提供')].join(' · ');
      return '<div class="diff-name" title="' + TFT.esc(cal + (raw ? ' ｜ 原名 ' + raw : '')) + '">' + TFT.esc(label) + '：' + TFT.esc(cn || '阵容名未映射') + '</div>';
    }

    function renderDiffTable() {
      const list = currentList();
      const vis = list.slice(0, state.shown);
      el('delta-h').textContent = '差值（' + TFT.metricName[state.metric] + '）';
      el('row-count').textContent = '当前显示 ' + vis.length + ' / ' + list.length + ' 条 · 共 ' + regions.length + ' 个地区';
      window.__tftPage.diffShown = vis.length;
      el('diff-body').innerHTML = vis.map(p => {
        const d = p.delta[state.metric];
        const dcls = d == null ? '' : (d === 0 ? ' zero' : (isUp(state.metric, d) ? ' up' : ' down'));
        const arrow = d == null || d === 0 ? '' : (isUp(state.metric, d) ? '▲ ' : '▼ ');
        const flag = (p.flags || []).indexOf('low_sample_region') >= 0 ? '<span class="flag low_sample">小样本区</span> ' : '';
        return '<tr>' +
          '<td>' + flag + '<span class="famname">' + TFT.esc(p.display_name) + '</span>' +
            '<div class="fam-sub">' + TFT.esc(p.family_id) + ' · <a href="index.html#f-' + TFT.esc(p.family_id) + '">看阵容</a></div>' +
            TFT.codeRowForSide(p.b) + '</td>' +
          '<td class="n">' + TFT.esc(fmtAbs(state.metric, p.a.metrics[state.metric])) + '<div class="fam-sub">全球</div></td>' +
          '<td class="n"><b>' + TFT.esc(fmtAbs(state.metric, p.b.metrics[state.metric])) + '</b><div class="fam-sub">' + TFT.esc(TFT.cn('region', p.b.region)) + '</div></td>' +
          '<td class="n"><span class="delta' + dcls + '">' + arrow + TFT.esc(fmtDelta(state.metric, d)) + '</span></td>' +
          '<td>' + compLine('基准', p.a) + compLine('本区', p.b) + '</td>' +
          '<td class="n">' + TFT.esc(TFT.sample(p.a.sample_size)) + '<br>/ ' + TFT.esc(TFT.sample(p.b.sample_size)) + '</td>' +
          '</tr>';
      }).join('') || '<tr><td colspan="6"><div class="empty">没有符合当前筛选的记录。</div></td></tr>';
      el('more').disabled = state.shown >= list.length;
      el('more').textContent = '加载更多（+' + Math.min(PAGE, Math.max(0, list.length - state.shown)) + '）';
      el('showall').disabled = state.shown >= list.length;
      el('pager-note').textContent = list.length > state.shown ? '第 1–' + state.shown + ' 条，共 ' + list.length + ' 条' : '已展示全部 ' + list.length + ' 条';

      const sel = regionSel.value;
      const warn = el('region-warn');
      if (sel !== 'all' && sel !== 'main' && (smallSet.has(sel) || excludedSet.has(sel))) {
        const r = regions.find(x => x.region === sel) || {};
        const st = statsByRegion.get(sel) || {};
        const why = excludedSet.has(sel)
          ? '该区对局整体偏少，已排除在主力结论外：' + TFT.esc(r.comp_count) + ' 套阵容里有 ' + TFT.esc(st.low_sample_comps == null ? '?' : st.low_sample_comps) + ' 套样本过少（占 ' + TFT.esc(st.low_sample_ratio == null ? '?' : (st.low_sample_ratio * 100).toFixed(1) + '%') + '），无法支撑跨区对比。'
          : '该区总对局只有 ' + TFT.esc(Number(r.total_boards).toLocaleString('zh-CN')) + ' 局，可比记录 ' + TFT.esc(byRegionCount[sel] || 0) + ' 条；数值仅供参考，不计入主力大区结论。';
        warn.innerHTML = '<div class="warnbox"><b>' + (excludedSet.has(sel) ? '已略过地区' : '小样本区') + '：' + TFT.esc(TFT.cn('region', sel)) + '</b>。' + why + '</div>';
      } else warn.innerHTML = '';
    }

    const debounced = TFT.debounce(renderDiffTable, 120);
    regionSel.addEventListener('change', () => { state.shown = PAGE; debounced(); });
    el('metric').addEventListener('change', () => { state.metric = el('metric').value; state.shown = PAGE; debounced(); });
    el('dq').addEventListener('input', TFT.debounce(() => { state.q = el('dq').value; state.shown = PAGE; renderDiffTable(); }, 120));
    el('dir').addEventListener('click', e => {
      const b = e.target.closest('.chip');
      if (!b) return;
      state.dir = b.dataset.dir;
      el('dir').querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b));
      state.shown = PAGE;
      renderDiffTable();
    });
    el('more').addEventListener('click', () => { state.shown += PAGE; renderDiffTable(); });
    el('showall').addEventListener('click', () => { state.shown = Infinity; renderDiffTable(); });

    const minSample = {};
    for (const p of pairs) {
      const r = p.b.region;
      minSample[r] = minSample[r] == null ? p.b.sample_size : Math.min(minSample[r], p.b.sample_size);
    }
    el('small-body').innerHTML = regions.filter(r => smallSet.has(r.region) || excludedSet.has(r.region)).map(r => {
      const st = statsByRegion.get(r.region) || {};
      const bad = excludedSet.has(r.region);
      return '<tr><td><b>' + TFT.esc(TFT.cn('region', r.region)) + '</b></td><td class="n">' + TFT.esc(Number(r.total_boards).toLocaleString('zh-CN')) + '</td>' +
        '<td class="n">' + TFT.esc(r.comp_count) + '</td><td class="n">' + TFT.esc(byRegionCount[r.region] || 0) + '</td>' +
        '<td class="n">' + TFT.esc(minSample[r.region] == null ? '—' : TFT.sample(minSample[r.region])) + '</td>' +
        '<td>' + (bad ? '<span class="flag anomaly">已整体略过 · 对局过少</span>' : '<span class="flag low_sample">默认折叠 · 样本偏少</span>') +
        (st.low_sample_comps != null ? '<div class="small">样本偏少的阵容 ' + TFT.esc(st.low_sample_comps) + '/' + TFT.esc(r.comp_count) + '（' + TFT.esc((st.low_sample_ratio * 100).toFixed(1)) + '%）</div>' : '') +
        '</td></tr>';
    }).join('');
    el('small-note').textContent =
      '小样本区提示：为避免少数对局误导判断，共略过 ' +
      ((div.counts || {}).region_blocked_low_sample == null ? '?' : div.counts.region_blocked_low_sample) + ' 条样本过少的记录；小样本区共保留 ' +
      ((div.counts || {}).pairs_flagged_low_sample_region == null ? '?' : div.counts.pairs_flagged_low_sample_region) + ' 条带标记对照，仅供参考。';

    function sbsSide(x) {
      const v = TFT.variantForSide(x);
      const cn = (v && v.name_cn) || '';
      const raw = v ? TFT.compRaw(v.source_comp_name, v.name_cn) : (x.source_comp_name || '');
      const m = x.metrics || {};
      const metrics = ['avg_place', 'top4_rate', 'win_rate', 'pick_rate'].map(k =>
        '<span style="margin-right:10px">' + TFT.metricName[k] + ' <b class="mono">' + TFT.esc(TFT.metricText(k, m[k])) + '</b></span>').join('');
      return '<div class="sbs-side"><div class="st">' + TFT.esc(TFT.sourceName(x.source)) + ' · ' + TFT.esc(TFT.cn('region', x.region)) + '</div>' +
        '<div class="small">' + TFT.esc([x.tier == null ? '段位未提供' : TFT.cn('tier', x.tier), x.window == null ? '时间窗未提供' : TFT.cn('window', x.window), '补丁 ' + (x.patch || '未提供')].join(' · ')) + '</div>' +
        '<div class="small">阵容：<span title="' + TFT.esc(raw) + '">' + TFT.esc(cn || '未映射') + '</span> · 样本 ' + TFT.esc(TFT.sample(x.sample_size)) + '</div>' +
        '<div class="m small">' + metrics + '</div>' + TFT.codeRowForSide(x) + '</div>';
    }
    el('sbs-n').textContent = sbs.length;
    let sbsLoaded = false;
    el('sbs-box').addEventListener('toggle', function () {
      if (!this.open || sbsLoaded) return;
      sbsLoaded = true;
      el('sbs-list').innerHTML = sbs.length ? sbs.map(x =>
        '<div class="sbs-card"><div class="sbs-head"><b>' + TFT.esc(x.display_name) + '</b>' +
          '<span class="small">' + TFT.esc(x.family_id) + '</span><span class="flag ghost">仅并排参考</span></div>' +
          '<div class="sbs-cols">' + sbsSide(x.a) + sbsSide(x.b) + '</div>' +
          '<ul class="reasons">' + (x.reasons || []).map(r => '<li>' + TFT.esc(TFT.localizeEnum(r)) + '</li>').join('') + '</ul></div>'
      ).join('') : '<div class="small">暂无可对照的记录。</div>';
    });

    window.__tftPage.diffAllRows = pairs.length;
    renderDiffTable();
  }

  /* ================= 纹章（emblems） ================= */
  function rowVal(r, idx, keys, dflt) {
    if (Array.isArray(r)) return r[idx];
    for (const k of keys) if (r && r[k] !== undefined) return r[k];
    return dflt;
  }
  function datatftName(id) {
    const hit = S.datatftById.get(String(id));
    return hit ? hit.name : '';
  }
  function datatftChip(id, lv) {
    const name = datatftName(id) || ('阵容 ' + id);
    const hit = S.datatftById.get(String(id));
    const href = hit && S.rankedIds.has(hit.family_id) ? ' href="index.html#f-' + TFT.esc(hit.family_id) + '"' : '';
    return '<a class="line-chip"' + href + '><b>' + TFT.esc(name) + '</b> ' + TFT.esc(lv == null ? '' : lv) + '</a>';
  }
  function unitByName(name) {
    const c = TFT.data.catalog || {};
    for (const u of Object.values(c.units || {})) if (u.name_cn === name) return u;
    return null;
  }

  function renderEmblemsLegacy(m) {
    if (!m) { el('emblem-body').innerHTML = '<div class="pending">资料整理中，稍后刷新查看。</div>'; window.__tftPage.mechanics = 'missing'; return; }
    const names = m.emblem_names || {};
    const embRows = m.emblem_rows || [];
    const single = m.emblem_single || {};
    const itemNames = m.item_names || {};
    const ids = Object.keys(names);
    if (!ids.length && !embRows.length) { el('emblem-body').innerHTML = '<div class="pending">资料整理中，稍后刷新查看。</div>'; return; }
    const counts = new Map();
    for (const r of embRows) {
      const e = String(rowVal(r, 0, ['embId', 'emblem_id', 'emblemId'], ''));
      counts.set(e, (counts.get(e) || 0) + 1);
    }
    const sortedIds = ids.sort((a, b) => (counts.get(String(b)) || 0) - (counts.get(String(a)) || 0));
    const state = { filter: 'all', q: '' };

    const toolbar = '<div class="toolbar"><span class="search"><input id="eq" type="search" placeholder="搜索纹章名…" aria-label="搜索纹章"></span>' +
      '<span id="efilters"><button type="button" class="chip on" data-ef="all">全部 ' + sortedIds.length + '</button>' +
      '<button type="button" class="chip" data-ef="has">有搭配数据</button>' +
      '<button type="button" class="chip" data-ef="single">仅单件数据</button></span></div>';
    el('emblem-body').innerHTML = toolbar + '<div class="emb-grid" id="emb-grid"></div><div id="emb-panel"></div>';

    function renderGrid() {
      const q = state.q.trim().toLowerCase();
      const list = sortedIds.filter(id => {
        const n = counts.get(String(id)) || 0;
        if (state.filter === 'has' && !n) return false;
        if (state.filter === 'single' && (n || !single[id])) return false;
        if (q && !(names[id] || '').toLowerCase().includes(q) && !String(id).includes(q)) return false;
        return true;
      });
      el('emb-grid').innerHTML = list.map(id => {
        const n = counts.get(String(id)) || 0;
        const s = single[id];
        const extra = !n && s ? '仅单件' : (n ? n + ' 条组合' : '无组合');
        return '<button type="button" class="emb-btn" data-emb="' + TFT.esc(id) + '">' +
          '<img src="assets/images/equips/' + TFT.esc(id) + '.png" alt="" loading="lazy" decoding="async" data-fb="章" data-fb-class="emb-ph">' +
          '<span><b>' + TFT.esc(names[id] || ('纹章 ' + id)) + '</b><span class="n">' + TFT.esc(extra) + '</span></span></button>';
      }).join('') || '<div class="empty">没有符合筛选条件的纹章。</div>';
      el('emb-grid').querySelectorAll('.emb-btn').forEach(b => b.addEventListener('click', () => show(b.dataset.emb)));
      return list;
    }

    const panel = el('emb-panel');
    function show(id) {
      el('emb-grid').querySelectorAll('.emb-btn').forEach(b => b.classList.toggle('on', b.dataset.emb === id));
      const rows = embRows.filter(r => String(rowVal(r, 0, ['embId', 'emblem_id', 'emblemId'], '')) === String(id));
      const s = single[id];
      let body = '';
      if (rows.length) {
        const parsed = rows.map(r => {
          const rawWearer = rowVal(r, 2, ['wearer', 'unit', 'unit_name'], '未提供');
          const hasWearer = rawWearer != null && String(rawWearer).trim() !== '';
          return {
            compId: rowVal(r, 1, ['comp_id', 'compId'], null),
            wearer: hasWearer ? String(rawWearer).trim() : '任意 / 未指定',
            hasWearer: hasWearer,
            comboAvg: Number(rowVal(r, 3, ['combo_avg_place', 'combo_avg'], NaN)),
            count: Number(rowVal(r, 4, ['count', 'n'], 0)) || 0,
            delta: Number(rowVal(r, 5, ['delta'], NaN)),
            items: rowVal(r, 6, ['items', 'item_ids'], []) || [],
            base: rowVal(r, 7, ['base_avg_place', 'base'], null),
          };
        }).sort((a, b) => (isNaN(a.delta) ? Infinity : a.delta) - (isNaN(b.delta) ? Infinity : b.delta) || b.count - a.count);
        body = '<div class="scroll" style="box-shadow:none"><table class="emb-table"><thead><tr><th>携带英雄</th><th>所属阵容</th><th class="n">带转职均名</th><th class="n">样本数</th><th class="n">名次差值</th><th>推荐另外两件</th><th class="n">正常均名</th></tr></thead><tbody>' +
          parsed.map(x => {
            const comp = datatftName(x.compId) || '未映射阵容';
            const u = x.hasWearer ? unitByName(x.wearer) : null;
            const wearer = !x.hasWearer
              ? '<span class="wearer"><span class="ph">—</span>任意 / 未指定</span>'
              : (u
                ? '<span class="wearer c' + (u.cost || 0) + '"><img src="assets/images/heros/default/' + TFT.esc(u.chessId) + '.jpg" alt="' + TFT.esc(x.wearer) + '" loading="lazy" decoding="async" data-fb="' + TFT.esc(String(x.wearer).slice(0, 1)) + '" data-fb-class="ph">' + TFT.esc(x.wearer) + '</span>'
                : '<span class="wearer"><span class="ph">' + TFT.esc(String(x.wearer).slice(0, 1)) + '</span>' + TFT.esc(x.wearer) + '</span>');
            const items = (x.items || []).map(i => {
              const nm = itemNames[String(i)] || String(i);
              return '<span class="emb-items" title="' + TFT.esc(nm) + '"><img src="assets/images/equips/' + TFT.esc(i) + '.png" alt="' + TFT.esc(nm) + '" loading="lazy" decoding="async" data-fb="?" data-fb-class="ph"></span>';
            }).join('');
            const dcls = isNaN(x.delta) ? '' : (x.delta < 0 ? 'delta-neg' : (x.delta > 0 ? 'delta-pos' : ''));
            return '<tr><td>' + wearer + '</td><td>' + TFT.esc(comp) + '</td>' +
              '<td class="n">' + TFT.esc(isNaN(x.comboAvg) ? '—' : TFT.num(x.comboAvg, 2)) + '</td>' +
              '<td class="n">' + (x.count < 50 ? '<span class="muted">' + TFT.esc(x.count) + '</span>' : '<b>' + TFT.esc(x.count) + '</b>') + '</td>' +
              '<td class="n"><span class="' + dcls + '">' + TFT.esc(isNaN(x.delta) ? '—' : TFT.signed(x.delta, '', 2)) + '</span></td>' +
              '<td><span class="emb-items">' + (items || '—') + '</span></td><td class="n">' + TFT.esc(x.base == null ? '—' : TFT.num(x.base, 2)) + '</td></tr>';
          }).join('') + '</tbody></table></div>';
      }
      if (s) body += '<div class="small" style="margin-top:6px">单件全服统计：共涉及 ' + TFT.esc(s.teams == null ? '?' : s.teams) + ' 套阵容、' + TFT.esc(s.groups == null ? '?' : s.groups) + ' 组搭配记录，单件最高样本 ' + TFT.esc(s.maxCount == null ? '?' : s.maxCount) + ' 场。</div>';
      if (!body) body = '<div class="small">这枚转职暂时没有可展示的搭配记录。</div>';
      panel.innerHTML = '<div class="emb-panel-head"><b>' + TFT.esc(names[id] || ('纹章 ' + id)) + '</b><span class="small">共 ' + rows.length + ' 条搭配记录 · 样本不足 50 场的数字会变淡</span></div>' + body;
    }
    el('eq').addEventListener('input', TFT.debounce(() => { state.q = el('eq').value; renderGrid(); }, 120));
    el('efilters').addEventListener('click', e => {
      const b = e.target.closest('.chip');
      if (!b) return;
      state.filter = b.dataset.ef;
      el('efilters').querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b));
      renderGrid();
    });
    const list = renderGrid();
    if (list.length) show(list[0]);
  }

  function renderEmblems(m, em) {
    if (!em || !Array.isArray(em.records) || !em.records.length) {
      return renderEmblemsLegacy(m);
    }
    const single = (m && m.emblem_single) || {};
    const embMeta = em.emblems || {};
    const names = {};
    if (m && m.emblem_names) Object.assign(names, m.emblem_names);
    for (const [id, info] of Object.entries(embMeta)) {
      if (!names[id] && info && info.name_cn) names[id] = info.name_cn;
    }
    const ids = Object.keys(names);
    const srcMeta = em.sources || {};
    const activeSources = (em.source_order || []).filter(s => srcMeta[s] && srcMeta[s].row_count > 0);
    const records = em.records;
    const multiMap = em.multi_source_highlights || {};
    const unitMeta = em.unit_stats_meta || {};
    const unitSources = (unitMeta.sources || []).filter(s => {
      const sm = (unitMeta.source_meta || {})[s];
      return sm ? sm.rows > 0 : true;
    });
    const recTypeLabel = {
      curated_board: '站位推荐',
      curated_alt: '备选出装',
      curated_early: '前期过渡',
      curated_priority: '纹章优先级',
    };
    const tierOrder = { S: 0, 'S+': 0, A: 1, B: 2, C: 3, D: 4, '+': 5 };
    const sourceRankMap = new Map((em.source_order || srcOrder).map((s, i) => [s, i]));
    const defaultDir = key => (key === 'count' || key === 'multi') ? 'desc' : 'asc';
    const SAMPLE_FILTERS = [0, 50, 100, 500];
    const state = {
      mode: 'comp',
      src: 'all',
      unitSrc: 'all',
      filter: 'all',
      sort: 'delta',
      sortDir: 'asc',
      minSample: 0,
      q: '',
      selectedEmb: null,
      unitDoc: null,
      unitLoading: false,
    };

    const countsByEmb = (srcFilter, isUnitMode) => {
      const c = new Map();
      if (isUnitMode) {
        const byEmb = (state.unitDoc && state.unitDoc.by_emblem) || {};
        for (const id of ids) {
          const arr = byEmb[id] || [];
          c.set(id, srcFilter === 'all' ? arr.length : arr.filter(r => r.source === srcFilter).length);
        }
        return c;
      }
      for (const r of records) {
        if (srcFilter !== 'all' && r.source !== srcFilter) continue;
        const id = String(r.emblem_id);
        c.set(id, (c.get(id) || 0) + 1);
      }
      return c;
    };

    const multiKey = r => (r.family_id && r.wearer_key) ? (r.emblem_id + '|' + r.family_id + '|' + r.wearer_key) : '';
    const multiSrcs = r => {
      const k = multiKey(r);
      return k && multiMap[k] ? multiMap[k] : null;
    };
    const compHref = r => {
      if (!r.family_id) return '';
      const isRanked = r.family_ranked === true || (r.family_ranked !== false && S.rankedIds.has(r.family_id));
      return 'index.html#' + (isRanked ? 'f-' : 'u-') + r.family_id;
    };
    const calLine = s => {
      const x = srcMeta[s] || {};
      return [x.region, x.tier, x.window, x.patch ? 'v' + x.patch : ''].filter(Boolean).join(' · ');
    };
    const wearerCell = (key, chessId, name, cost) => {
      if (!key && !name) return '<span class="wearer"><span class="ph">—</span>任意 / 未指定</span>';
      const label = name || key;
      const href = key ? 'items.html#u=' + encodeURIComponent(key) : '';
      const img = chessId != null
        ? '<img src="assets/images/heros/default/' + TFT.esc(chessId) + '.jpg" alt="' + TFT.esc(label) + '" loading="lazy" decoding="async" data-fb="' + TFT.esc(String(label).slice(0, 1)) + '" data-fb-class="ph">'
        : '<span class="ph">' + TFT.esc(String(label).slice(0, 1)) + '</span>';
      const inner = href
        ? '<a class="emb-wearer-link" href="' + TFT.esc(href) + '" title="去装备查询查看 ' + TFT.esc(label) + ' 推荐装备">' + TFT.esc(label) + '</a>'
        : TFT.esc(label);
      return '<span class="wearer c' + (cost || 0) + '">' + img + inner + '</span>';
    };
    const applySampleFilter = rows => {
      if (!(state.minSample > 0)) return rows;
      return rows.filter(r => r.count != null && Number.isFinite(Number(r.count)) && Number(r.count) >= state.minSample);
    };
    const sortTh = (col, label, isNum) => {
      const active = state.sort === col;
      const cls = 'th-sort-btn' + (active ? (state.sortDir === 'desc' ? ' is-desc' : ' is-asc') : '');
      const ariaSort = active ? (state.sortDir === 'desc' ? 'descending' : 'ascending') : 'none';
      return '<th' + (isNum ? ' class="n"' : '') + ' aria-sort="' + ariaSort + '">' +
        '<button type="button" class="' + cls + '" data-sort-col="' + TFT.esc(col) + '" title="点击按' + TFT.esc(label) + '升序/降序切换">' +
          '<span>' + TFT.esc(label) + '</span>' +
          '<span class="th-sort-arrows" aria-hidden="true"><i class="arr-up">▲</i><i class="arr-dn">▼</i></span>' +
        '</button></th>';
    };
    const sampleFilterHTML = () => '<span class="emb-sample-filter" id="emb-sample-filter" role="group" aria-label="样本数筛选">' +
      '<span class="emb-sf-lbl">样本筛选</span>' +
      SAMPLE_FILTERS.map(v => {
        const on = state.minSample === v;
        const txt = v === 0 ? '全部' : '≥ ' + v;
        const tip = v === 0 ? '显示全部记录（含攻略推荐与低样本）' : '仅保留样本数 ≥ ' + v + ' 场的统计记录（不含无样本数的策展源）';
        return '<button type="button" class="emb-sf-btn' + (on ? ' on' : '') + '" data-min-sample="' + v + '" aria-pressed="' + String(on) + '" title="' + TFT.esc(tip) + '">' + TFT.esc(txt) + '</button>';
      }).join('') +
      '</span>';
    const compareRecords = (a, b, isCompMode) => {
      const dirSign = state.sortDir === 'desc' ? -1 : 1;
      if (isCompMode && state.sort === 'multi') {
        const am = (multiSrcs(a) || []).length;
        const bm = (multiSrcs(b) || []).length;
        if (bm !== am) return bm - am;
        const at = a.source_kind === 'curated' ? 0 : 1;
        const bt = b.source_kind === 'curated' ? 0 : 1;
        if (at !== bt) return at - bt;
        if (at === 0) return (tierOrder[a.curated_tier] ?? 9) - (tierOrder[b.curated_tier] ?? 9);
        const ad = a.delta == null ? Infinity : Number(a.delta);
        const bd = b.delta == null ? Infinity : Number(b.delta);
        return ad - bd;
      }
      if (state.sort === 'source') {
        const sa = sourceRankMap.has(a.source) ? sourceRankMap.get(a.source) : 99;
        const sb = sourceRankMap.has(b.source) ? sourceRankMap.get(b.source) : 99;
        if (sa !== sb) return (sa - sb) * dirSign;
        const ad = a.delta == null ? Infinity : Number(a.delta);
        const bd = b.delta == null ? Infinity : Number(b.delta);
        if (ad !== bd) return ad - bd;
        return (b.count || 0) - (a.count || 0);
      }
      if (state.sort === 'avg') {
        const av = a.avg_place != null && Number.isFinite(Number(a.avg_place)) ? Number(a.avg_place) : null;
        const bv = b.avg_place != null && Number.isFinite(Number(b.avg_place)) ? Number(b.avg_place) : null;
        if (av == null && bv == null) return 0;
        if (av == null) return 1;
        if (bv == null) return -1;
        if (av !== bv) return (av - bv) * dirSign;
        return (b.count || 0) - (a.count || 0);
      }
      if (state.sort === 'count') {
        const ac = a.count != null && Number.isFinite(Number(a.count)) ? Number(a.count) : null;
        const bc = b.count != null && Number.isFinite(Number(b.count)) ? Number(b.count) : null;
        if (ac == null && bc == null) return 0;
        if (ac == null) return 1;
        if (bc == null) return -1;
        if (ac !== bc) return (ac - bc) * dirSign;
        const ad = a.delta == null ? Infinity : Number(a.delta);
        const bd = b.delta == null ? Infinity : Number(b.delta);
        return ad - bd;
      }
      /* 默认 delta：有差值统计行(0) → 无差值统计行(1) → 策展源(2)，缺省值始终沉底 */
      const ak = (a.delta != null && Number.isFinite(Number(a.delta))) ? 0 : (a.source_kind !== 'curated' ? 1 : 2);
      const bk = (b.delta != null && Number.isFinite(Number(b.delta))) ? 0 : (b.source_kind !== 'curated' ? 1 : 2);
      if (ak !== bk) return ak - bk;
      if (ak === 0) {
        const ad = Number(a.delta), bd = Number(b.delta);
        if (ad !== bd) return (ad - bd) * dirSign;
        return (b.count || 0) - (a.count || 0);
      }
      if (ak === 1) {
        const av = a.avg_place == null ? Infinity : Number(a.avg_place);
        const bv = b.avg_place == null ? Infinity : Number(b.avg_place);
        return av - bv || (b.count || 0) - (a.count || 0);
      }
      return (tierOrder[a.curated_tier] ?? 9) - (tierOrder[b.curated_tier] ?? 9);
    };
    const sortRecords = (list, isCompMode = true) => list.slice().sort((a, b) => compareRecords(a, b, isCompMode));

    const noteRowsHTML = activeSources.map(s => {
      const x = srcMeta[s];
      return '<div class="emb-note-row">' + TFT.sourceTag(s) +
        '<span class="emb-note-cal">' + TFT.esc(calLine(s)) + ' · ' + TFT.esc(x.row_count) + ' 条 / ' + TFT.esc(x.emblems_covered) + ' 纹章</span>' +
        '<span>' + TFT.esc(x.note || '') + '</span></div>';
    }).join('');
    const unavailHTML = (em.unavailable_sources_note || []).length
      ? '<ul class="emb-note-unavail">' + em.unavailable_sources_note.map(t => '<li>' + TFT.esc(t) + '</li>').join('') + '</ul>'
      : '';

    const shellHTML =
      '<div class="emb-mode-bar">' +
        '<div class="emb-mode-switch" id="emb-mode-switch" role="group" aria-label="视图切换">' +
          '<button type="button" class="emb-mode-btn on" data-mode="comp" aria-pressed="true">按阵容 × 携带者（' + TFT.esc(records.length) + '）</button>' +
          '<button type="button" class="emb-mode-btn" data-mode="unit" aria-pressed="false">单英雄纹章汇总（' + TFT.esc(unitMeta.rows || 0) + '）</button>' +
        '</div>' +
        '<span class="emb-mode-hint">覆盖 ' + TFT.esc(activeSources.length) + ' 平台 · 仅并列展示，不跨源平均 · 多源交集标「N源」</span>' +
      '</div>' +
      '<div id="emb-unit-warn" class="emb-unit-warn" hidden><b>口径提示</b>：' + TFT.esc(unitMeta.note || '汇总自 unit-items/*.json（全阵容混合的单英雄纹章数据，无具体阵容维度），与「按阵容 × 携带者」严格分离、互不混算。') + '</div>' +
      '<div class="emb-src-bar" id="emb-src-bar" role="group" aria-label="数据源筛选"></div>' +
      '<details class="emb-notes-box" id="emb-notes-box">' +
        '<summary><span class="tri" aria-hidden="true">▶</span>各数据源口径、版本与未接入说明（' + TFT.esc(activeSources.length) + ' 源已接入）</summary>' +
        '<div class="emb-src-notes">' + noteRowsHTML + unavailHTML + '</div>' +
      '</details>' +
      '<div class="toolbar">' +
        '<span class="search"><input id="eq" type="search" placeholder="搜索纹章名…" aria-label="搜索纹章"></span>' +
        '<span id="efilters">' +
          '<button type="button" class="chip on" data-ef="all">全部 ' + ids.length + '</button>' +
          '<button type="button" class="chip" data-ef="has">有搭配数据</button>' +
          '<button type="button" class="chip" data-ef="single">仅单件数据</button>' +
        '</span>' +
        '<label class="emb-sort-wrap">排序 <select id="esort" class="emb-sort" aria-label="排序方式">' +
          '<option value="delta">按名次差值（delta 越负越靠前）</option>' +
          '<option value="avg">按场均名次（越低越靠前）</option>' +
          '<option value="count">按样本量（由高到低）</option>' +
          '<option value="source">按来源平台</option>' +
          '<option value="multi">按多源交集 / 攻略优先</option>' +
        '</select></label>' +
      '</div>' +
      '<div class="emb-grid" id="emb-grid"></div>' +
      '<div id="emb-panel"></div>';
    el('emblem-body').innerHTML = shellHTML;

    function renderSourceBar() {
      const bar = el('emb-src-bar');
      if (state.mode === 'unit') {
        const smMap = unitMeta.source_meta || {};
        const total = unitMeta.rows || 0;
        bar.innerHTML =
          '<button type="button" class="emb-src-chip' + (state.unitSrc === 'all' ? ' on' : '') + '" data-src="all">全部统计源 <span class="emb-cnt">' + TFT.esc(total) + '</span></button>' +
          unitSources.map(s => {
            const x = smMap[s] || {};
            const p = (srcMeta[s] && srcMeta[s].patch) || x.patch || '';
            return '<button type="button" class="emb-src-chip ' + TFT.esc(s) + (state.unitSrc === s ? ' on' : '') + '" data-src="' + TFT.esc(s) + '" title="' + TFT.esc(calLine(s)) + '">' +
              '<span class="emb-dot" aria-hidden="true"></span>' + TFT.esc(TFT.sourceName(s)) +
              (p ? ' <span class="emb-kind">' + TFT.esc(p) + '</span>' : '') +
              ' <span class="emb-cnt">' + TFT.esc(x.rows != null ? x.rows : '') + '</span></button>';
          }).join('');
        return;
      }
      bar.innerHTML =
        '<button type="button" class="emb-src-chip' + (state.src === 'all' ? ' on' : '') + '" data-src="all">全部来源 <span class="emb-cnt">' + TFT.esc(records.length) + '</span></button>' +
        activeSources.map(s => {
          const x = srcMeta[s];
          const kLabel = x.kind === 'curated' ? '策' : '统';
          return '<button type="button" class="emb-src-chip ' + TFT.esc(s) + (state.src === s ? ' on' : '') + '" data-src="' + TFT.esc(s) + '" title="' + TFT.esc(calLine(s) + (x.note ? ' · ' + x.note : '')) + '">' +
            '<span class="emb-dot" aria-hidden="true"></span>' + TFT.esc(x.label || TFT.sourceName(s)) +
            ' <span class="emb-kind">' + kLabel + '</span>' +
            ' <span class="emb-cnt">' + TFT.esc(x.row_count) + '</span></button>';
        }).join('');
    }

    function renderGrid() {
      const q = state.q.trim().toLowerCase();
      const isUnit = state.mode === 'unit';
      const activeSrc = isUnit ? state.unitSrc : state.src;
      const counts = countsByEmb(activeSrc, isUnit);
      const sortedIds = ids.slice().sort((a, b) => (counts.get(b) || 0) - (counts.get(a) || 0));
      const list = sortedIds.filter(id => {
        const n = counts.get(id) || 0;
        if (state.filter === 'has' && !n) return false;
        if (state.filter === 'single' && (n || !single[id])) return false;
        if (q && !(names[id] || '').toLowerCase().includes(q) && !String(id).includes(q)) return false;
        return true;
      });
      el('emb-grid').innerHTML = list.map(id => {
        const n = counts.get(id) || 0;
        const s = single[id];
        const extra = !n && s ? '仅单件' : (n ? n + ' 条组合' : '无组合');
        return '<button type="button" class="emb-btn' + (state.selectedEmb === id ? ' on' : '') + '" data-emb="' + TFT.esc(id) + '">' +
          '<img src="assets/images/equips/' + TFT.esc(id) + '.png" alt="" loading="lazy" decoding="async" data-fb="章" data-fb-class="emb-ph">' +
          '<span><b>' + TFT.esc(names[id] || ('纹章 ' + id)) + '</b><span class="n">' + TFT.esc(extra) + '</span></span></button>';
      }).join('') || '<div class="empty">没有符合筛选条件的纹章。</div>';
      el('emb-grid').querySelectorAll('.emb-btn').forEach(b => b.addEventListener('click', () => show(b.dataset.emb)));
      return list;
    }

    function showUnit(id) {
      const panel = el('emb-panel');
      if (state.unitLoading) {
        panel.innerHTML = '<div class="pending">正在按需加载单英雄纹章汇总数据…</div>';
        return;
      }
      if (!state.unitDoc) {
        panel.innerHTML = '<div class="pending">单英雄纹章汇总数据加载失败，请稍后重试。</div>';
        return;
      }
      const byEmb = state.unitDoc.by_emblem || {};
      let srcRows = (byEmb[id] || []).slice();
      if (state.unitSrc !== 'all') srcRows = srcRows.filter(r => r.source === state.unitSrc);
      const rows = sortRecords(applySampleFilter(srcRows), false);
      const body = rows.length
        ? '<div class="scroll" style="box-shadow:none"><table class="emb-table unit-mode"><thead><tr>' +
            sortTh('source', '来源', false) + '<th>携带英雄</th>' + sortTh('avg', '均名', true) + sortTh('count', '样本数', true) + sortTh('delta', '名次差值', true) + '<th class="n">前四率</th><th class="n">登顶率</th>' +
          '</tr></thead><tbody>' +
          rows.map(r => {
            const dcls = r.delta == null ? '' : (r.delta < 0 ? 'delta-neg' : (r.delta > 0 ? 'delta-pos' : ''));
            return '<tr>' +
              '<td><span class="emb-src-cell">' + TFT.sourceTag(r.source) + (r.patch ? '<span class="emb-patch">v' + TFT.esc(r.patch) + '</span>' : '') + '</span></td>' +
              '<td>' + wearerCell(r.wearer_key, r.wearer_chess_id, r.wearer_name, r.wearer_cost) + '</td>' +
              '<td class="n">' + TFT.esc(r.avg_place == null ? '—' : TFT.num(r.avg_place, 2)) + '</td>' +
              '<td class="n">' + (r.count == null ? '—' : (r.count < 50 ? '<span class="muted">' + TFT.esc(r.count) + '</span>' : '<b>' + TFT.esc(r.count) + '</b>')) + '</td>' +
              '<td class="n">' + (r.delta == null ? '<span class="emb-nodelta">源站未提供基准对比</span>' : '<span class="' + dcls + '">' + TFT.esc(TFT.signed(r.delta, '', 2)) + '</span>') + '</td>' +
              '<td class="n">' + TFT.esc(r.top4_rate == null ? '—' : TFT.pct(r.top4_rate, 1)) + '</td>' +
              '<td class="n">' + TFT.esc(r.win_rate == null ? '—' : TFT.pct(r.win_rate, 1)) + '</td>' +
            '</tr>';
          }).join('') + '</tbody></table></div>'
        : (srcRows.length && state.minSample > 0
          ? '<div class="empty">当前样本筛选（≥ ' + TFT.esc(state.minSample) + ' 场）下暂无匹配记录，可调低阈值或切回「全部」。</div>'
          : '<div class="empty">当前筛选下该纹章暂无单英雄汇总记录。</div>');
      const unitCountTxt = state.minSample > 0
        ? '共 ' + rows.length + ' / ' + srcRows.length + ' 条记录'
        : '共 ' + rows.length + ' 条记录';
      panel.innerHTML = '<div class="emb-panel-head"><div class="emb-panel-info"><b>' + TFT.esc(names[id] || ('纹章 ' + id)) + ' · 单英雄纹章汇总</b>' +
        '<span class="small">' + unitCountTxt + '（样本 ≥ ' + TFT.esc(unitMeta.min_count || 30) + '，无阵容维度）</span></div>' +
        sampleFilterHTML() + '</div>' + body;
    }

    function show(id) {
      state.selectedEmb = id;
      el('emb-grid').querySelectorAll('.emb-btn').forEach(b => b.classList.toggle('on', b.dataset.emb === id));
      if (state.mode === 'unit') { showUnit(id); return; }
      const panel = el('emb-panel');
      let baseRows = records.filter(r => String(r.emblem_id) === String(id));
      if (state.src !== 'all') baseRows = baseRows.filter(r => r.source === state.src);
      const rows = sortRecords(applySampleFilter(baseRows), true);
      const s = single[id];
      const srcSum = new Map();
      for (const r of rows) srcSum.set(r.source, (srcSum.get(r.source) || 0) + 1);
      const sumText = [...srcSum.entries()].map(([k, v]) => TFT.sourceName(k) + ' ' + v).join(' · ');
      let body = '';
      if (rows.length) {
        body = '<div class="scroll" style="box-shadow:none"><table class="emb-table"><thead><tr>' +
          sortTh('source', '来源', false) + '<th>携带英雄</th><th>所属阵容</th>' + sortTh('avg', '均名', true) + sortTh('count', '样本数', true) + sortTh('delta', '名次差值', true) + '<th>搭配其余装备</th><th>基准 / 口径</th>' +
          '</tr></thead><tbody>' +
          rows.map(r => {
            const href = compHref(r);
            const compName = r.family_name || r.source_comp_name || '未映射阵容';
            const rawDiff = r.source_comp_name && r.family_name && r.source_comp_name !== r.family_name ? ('原名：' + r.source_comp_name) : '';
            const ms = multiSrcs(r);
            const msBadge = ms && ms.length >= 2
              ? '<span class="emb-badge-multi" title="同纹章 + 同家族 + 同携带者同时出现于：' + TFT.esc(ms.map(TFT.sourceName).join(' / ')) + '（不跨源平均）">' + TFT.esc(ms.length) + '源</span>'
              : '';
            const tierBadge = r.curated_tier ? '<span class="emb-tier" title="攻略源标注梯队">' + TFT.esc(r.curated_tier) + '</span>' : '';
            const compHTML = '<div class="emb-comp-cell">' +
              (href
                ? '<a class="emb-comp-link" href="' + TFT.esc(href) + '" title="' + TFT.esc((rawDiff ? rawDiff + ' · ' : '') + '点击跳转阵容详情') + '">' + TFT.esc(compName) + '</a>'
                : '<span title="' + TFT.esc(rawDiff || '未归入本站主榜家族') + '">' + TFT.esc(compName) + '</span>') +
              tierBadge + msBadge + '</div>';
            const dcls = r.delta == null ? '' : (r.delta < 0 ? 'delta-neg' : (r.delta > 0 ? 'delta-pos' : ''));
            const deltaCell = r.source_kind === 'curated'
              ? '<span class="emb-curated">攻略推荐</span>'
              : (r.delta != null
                ? '<span class="' + dcls + '">' + TFT.esc(TFT.signed(r.delta, '', 2)) + '</span>'
                : '<span class="emb-nodelta">源站未提供基准对比</span>');
            const items = (r.other_items || []).map(it => {
              const nm = it.name || it.key || String(it.id);
              return it.id != null
                ? '<img src="assets/images/equips/' + TFT.esc(it.id) + '.png" alt="' + TFT.esc(nm) + '" title="' + TFT.esc(nm) + '" loading="lazy" decoding="async" data-fb="?" data-fb-class="ph">'
                : '<span class="ph" title="' + TFT.esc(nm) + '">?</span>';
            }).join('');
            let scope = '';
            if (r.source_kind === 'curated') {
              const rt = recTypeLabel[r.record_type] || '攻略推荐';
              scope = '<b>' + TFT.esc(rt) + '</b> · 无数值统计';
            } else if (r.source === 'datatft') {
              scope = r.base_place != null ? '基准 ' + TFT.esc(TFT.num(r.base_place, 2)) + '（不带纹章）' : '同阵纹章对比';
            } else if (r.source === 'metatft') {
              scope = (r.base_place != null ? '基准 ' + TFT.esc(TFT.num(r.base_place, 2)) + ' · ' : '') + 'place_change · 无前四/登顶';
            } else if (r.source === 'tactics') {
              const parts = [];
              if (r.base_place != null) parts.push('整阵 ' + TFT.num(r.base_place, 2));
              if (r.top4_rate != null) parts.push('前四 ' + TFT.num(r.top4_rate, 1) + '%');
              if (r.win_rate != null) parts.push('登顶 ' + TFT.num(r.win_rate, 1) + '%');
              scope = TFT.esc(parts.join(' · ') || 'itemDeltas 口径');
            } else if (r.source === 'opgg') {
              const parts = ['整套阵容口径'];
              if (r.top4_rate != null) parts.push('前四 ' + TFT.num(r.top4_rate, 1) + '%');
              if (r.win_rate != null) parts.push('登顶 ' + TFT.num(r.win_rate, 1) + '%');
              scope = TFT.esc(parts.join(' · '));
            }
            const cntHTML = r.count == null
              ? (r.source_kind === 'curated' ? '<span class="muted">—</span>' : '<span class="muted">不公开</span>')
              : (r.count < 50 ? '<span class="muted">' + TFT.esc(r.count) + '</span>' : '<b>' + TFT.esc(r.count) + '</b>');
            return '<tr>' +
              '<td><span class="emb-src-cell">' + TFT.sourceTag(r.source) + (r.patch ? '<span class="emb-patch">v' + TFT.esc(r.patch) + '</span>' : '') + '</span></td>' +
              '<td>' + wearerCell(r.wearer_key, r.wearer_chess_id, r.wearer_name, r.wearer_cost) + '</td>' +
              '<td>' + compHTML + '</td>' +
              '<td class="n">' + TFT.esc(r.avg_place == null ? '—' : TFT.num(r.avg_place, 2)) + '</td>' +
              '<td class="n">' + cntHTML + '</td>' +
              '<td class="n">' + deltaCell + '</td>' +
              '<td><span class="emb-items">' + (items || '—') + '</span></td>' +
              '<td class="emb-scope"' + (r.note ? ' title="' + TFT.esc(r.note) + '"' : '') + '>' + scope + '</td>' +
            '</tr>';
          }).join('') + '</tbody></table></div>';
      } else if (baseRows.length && state.minSample > 0) {
        body = '<div class="empty">当前样本筛选（≥ ' + TFT.esc(state.minSample) + ' 场）下暂无匹配记录，可调低阈值或切回「全部」。</div>';
      } else {
        body = '<div class="empty">当前来源筛选下，这枚纹章暂时没有搭配记录。</div>';
      }
      if (s) {
        body += '<div class="small" style="margin-top:6px">DataTFT 单件全服统计：共涉及 ' + TFT.esc(s.teams == null ? '?' : s.teams) + ' 套阵容、' + TFT.esc(s.groups == null ? '?' : s.groups) + ' 组搭配记录，单件最高样本 ' + TFT.esc(s.maxCount == null ? '?' : s.maxCount) + ' 场。</div>';
      }
      const countTxt = state.minSample > 0
        ? '当前展示 ' + rows.length + ' / ' + baseRows.length + ' 条'
        : '当前展示 ' + rows.length + ' 条';
      panel.innerHTML = '<div class="emb-panel-head"><div class="emb-panel-info"><b>' + TFT.esc(names[id] || ('纹章 ' + id)) + '</b>' +
        '<span class="small">' + countTxt + (sumText ? '（' + TFT.esc(sumText) + '）' : '') + ' · 样本不足 50 场的数字会变淡 · 不同源口径不混算</span></div>' +
        sampleFilterHTML() + '</div>' + body;
    }

    async function switchMode(mode) {
      if (state.mode === mode) return;
      state.mode = mode;
      el('emb-mode-switch').querySelectorAll('.emb-mode-btn').forEach(b => {
        const on = b.dataset.mode === mode;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      });
      el('emb-unit-warn').hidden = mode !== 'unit';
      if (mode === 'unit' && !state.unitDoc && !state.unitLoading) {
        state.unitLoading = true;
        renderSourceBar();
        showUnit(state.selectedEmb || ids[0]);
        state.unitDoc = await TFT.tryLoad('emblems-unit-stats');
        state.unitLoading = false;
      }
      renderSourceBar();
      const list = renderGrid();
      const next = (state.selectedEmb && list.includes(state.selectedEmb)) ? state.selectedEmb : (list[0] || ids[0]);
      if (next) show(next);
    }

    el('emb-mode-switch').addEventListener('click', e => {
      const b = e.target.closest('.emb-mode-btn');
      if (b) switchMode(b.dataset.mode);
    });
    el('emb-src-bar').addEventListener('click', e => {
      const b = e.target.closest('.emb-src-chip');
      if (!b) return;
      if (state.mode === 'unit') state.unitSrc = b.dataset.src;
      else state.src = b.dataset.src;
      renderSourceBar();
      const list = renderGrid();
      if (state.selectedEmb && list.includes(state.selectedEmb)) show(state.selectedEmb);
      else if (list.length) show(list[0]);
    });
    el('eq').addEventListener('input', TFT.debounce(() => { state.q = el('eq').value; renderGrid(); }, 120));
    el('efilters').addEventListener('click', e => {
      const b = e.target.closest('.chip');
      if (!b) return;
      state.filter = b.dataset.ef;
      el('efilters').querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b));
      renderGrid();
    });
    el('esort').addEventListener('change', () => {
      state.sort = el('esort').value;
      state.sortDir = defaultDir(state.sort);
      if (state.selectedEmb) show(state.selectedEmb);
    });
    el('emb-panel').addEventListener('click', e => {
      const sortBtn = e.target.closest('.th-sort-btn[data-sort-col]');
      if (sortBtn) {
        const col = sortBtn.dataset.sortCol;
        if (state.sort === col) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        else { state.sort = col; state.sortDir = defaultDir(col); }
        const sel = el('esort');
        if (sel && [...sel.options].some(o => o.value === col)) sel.value = col;
        if (state.selectedEmb) show(state.selectedEmb);
        return;
      }
      const sfBtn = e.target.closest('.emb-sf-btn[data-min-sample]');
      if (sfBtn) {
        state.minSample = Number(sfBtn.dataset.minSample) || 0;
        if (state.selectedEmb) show(state.selectedEmb);
      }
    });

    renderSourceBar();
    const list = renderGrid();
    if (list.length) show(list[0]);
  }

  /* ================= 机制页 ================= */
  function renderMechPage(m) {
    if (!m) {
      window.__tftPage.mechanics = 'missing';
      ['unlock-body', 'trait-cards', 'lines-body', 'flow-body', 'summary-body'].forEach(id => {
        if (has(id)) el(id).innerHTML = '<div class="pending">资料整理中，稍后刷新查看。</div>';
      });
      return;
    }
    renderUnlock(m);
    renderTraitCards(m);
    renderLines(m);
    renderFlow(m);
    renderSummary(m);
  }

  function renderUnlock(m) {
    const list = m.unlock || [];
    if (!list.length) { el('unlock-body').innerHTML = '<div class="pending">资料整理中，稍后刷新查看。</div>'; return; }
    const prices = [...new Set(list.map(u => u.price))].sort((a, b) => a - b);
    const groups = prices.map(p => {
      const items = list.filter(u => u.price === p);
      return '<div class="unlock-group"><h3>' + TFT.esc(p) + ' 费（' + items.length + '）</h3>' +
        items.map(u => '<div class="unlock-card c' + u.price + '">' + TFT.portrait(u.id, u.price, u.name) +
          '<div><b>' + TFT.esc(u.name) + '</b><span class="small">' + TFT.esc(u.desc) + '</span></div></div>').join('') +
        '</div>';
    }).join('');
    el('unlock-body').innerHTML = '<div class="unlock-grid">' + groups + '</div>' +
      '<p class="small" style="margin-top:8px">解锁说明来自游戏官方机制文本，实际触发条件以游戏客户端为准。</p>';
  }

  function renderTraitCards(m) {
    const mount = el('trait-cards');
    if (!mount) return;
    const traits = m.trait_rows || [];
    if (!traits.length) return;
    mount.innerHTML = '<div class="lines-grid">' + traits.map(t =>
      '<div class="line-card"><h3>' + TFT.esc(t.name) + '</h3><div class="line-chips">' +
      (t.teams || []).map(([cid, lv]) => datatftChip(cid, lv)).join('') + '</div></div>').join('') + '</div>';
  }

  function renderLines(m) {
    const lines = m.lines;
    if (!lines) { el('lines-body').innerHTML = '<div class="pending">资料整理中，稍后刷新查看。</div>'; return; }
    let groups = [];
    if (Array.isArray(lines)) {
      groups = lines.map(x => typeof x === 'string' ? { tag: x, comps: [] } : { tag: x.tag || x.name || x.label || '未命名', comps: x.comps || x.items || x.list || x.teams || [] });
    } else if (typeof lines === 'object') {
      groups = Object.entries(lines).map(([k, v]) => ({ tag: k, comps: Array.isArray(v) ? v : [] }));
    }
    groups = groups.filter(g => g.tag && (g.comps || []).length);
    if (!groups.length) { el('lines-body').innerHTML = '<div class="pending">资料整理中，稍后刷新查看。</div>'; return; }
    el('lines-body').innerHTML = '<div class="lines-grid">' + groups.map(g => {
      const chips = (g.comps || []).map(c => {
        if (c == null) return '';
        if (typeof c === 'string' || typeof c === 'number') {
          const name = datatftName(c) || ('阵容 ' + c);
          const hit = S.datatftById.get(String(c));
          const href = hit && S.rankedIds.has(hit.family_id) ? ' href="index.html#f-' + TFT.esc(hit.family_id) + '"' : '';
          return '<a class="line-chip"' + href + '>' + TFT.esc(name) + '</a>';
        }
        const cid = c.id != null ? c.id : c.comp_id;
        const name = c.name_cn || c.name || datatftName(cid) || (cid != null ? '阵容 ' + cid : '未命名');
        const rank = c.rank != null ? ' #' + c.rank : '';
        const hit = cid != null ? S.datatftById.get(String(cid)) : null;
        const href = hit && S.rankedIds.has(hit.family_id) ? ' href="index.html#f-' + TFT.esc(hit.family_id) + '"' : '';
        return '<a class="line-chip"' + href + '><b>' + TFT.esc(name) + '</b>' + TFT.esc(rank) + '</a>';
      }).join('');
      return '<div class="line-card"><h3>' + TFT.esc(g.tag) + '</h3><div class="line-chips">' + chips + '</div></div>';
    }).join('') + '</div>';

    if (m.open_signals && typeof m.open_signals === 'object' && !Array.isArray(m.open_signals)) {
      const entries = Object.entries(m.open_signals).map(([cid, sig]) => ({ name: datatftName(cid) || ('阵容 ' + cid), sig: String(sig) }));
      const wrap = document.createElement('div');
      wrap.innerHTML = '<h3 style="margin:16px 0 6px;font-size:14px">开局条件</h3>' +
        '<div class="toolbar"><span class="search"><input id="sq" type="search" placeholder="搜索阵容名或开局条件…" aria-label="搜索开局条件"></span><span class="count" id="sig-count"></span></div>' +
        '<div class="sig-grid" id="sig-grid"></div>';
      el('lines-body').appendChild(wrap);
      const renderSigs = () => {
        const q = (el('sq').value || '').trim().toLowerCase();
        const list = entries.filter(x => !q || x.name.toLowerCase().includes(q) || x.sig.toLowerCase().includes(q));
        el('sig-grid').innerHTML = list.map(x => '<div class="sig-card"><b>' + TFT.esc(x.name) + '</b><span>' + TFT.esc(x.sig) + '</span></div>').join('') ||
          '<div class="empty">没有匹配的开局条件。</div>';
        el('sig-count').textContent = list.length + ' / ' + entries.length + ' 条';
      };
      el('sq').addEventListener('input', TFT.debounce(renderSigs, 120));
      renderSigs();
    }
  }

  function localizeMechText(root) {
    const phrases = [['本页 38 套', 'DataTFT 的 38 套'], ['本页 38', 'DataTFT 的 38']];
    const words = [[/\bdelta\b/g, '差值'], [/\bcount\b/g, '组合数'], [/\bAPI\b/g, '接口']];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);
    for (const t of nodes) {
      let v = t.nodeValue;
      for (const [a, b] of phrases) v = v.split(a).join(b);
      for (const [re, b] of words) v = v.replace(re, b);
      if (v !== t.nodeValue) t.nodeValue = v;
    }
  }
  function renderFlow(m) {
    if (m.flow_html) { el('flow-body').innerHTML = m.flow_html; localizeMechText(el('flow-body')); }
    else el('flow-body').innerHTML = '<div class="pending">资料整理中，稍后刷新查看。</div>';
  }
  function renderSummary(m) {
    if (m.summary_html) {
      el('summary-body').innerHTML = '<div class="flow-body">' + m.summary_html + '</div>';
      localizeMechText(el('summary-body'));
    } else el('summary-body').innerHTML = '<div class="pending">资料整理中，稍后刷新查看。</div>';
  }

  /* ================= 海克斯强化（augments） ================= */
  function renderAugmentsPage() {
    const doc = TFT.data['augment-lineups-index'];
    if (!doc || !Array.isArray(doc.augments) || !doc.augments.length) {
      if (has('aug-grid')) el('aug-grid').innerHTML = '<div class="pending">强化数据整理中，稍后刷新查看。</div>';
      return;
    }
    const augs = doc.augments;
    const counts = doc.counts || {};
    const tiers = doc.tiers || [];
    const tierLabel = {}, tierShort = {};
    for (const t of tiers) { tierLabel[t.key] = t.label; tierShort[t.key] = t.short || t.label; }
    const SRC_ORDER = ['tftlabs', 'lolchess', 'tftacademy', 'datatft', 'tactics', 'opgg', 'metatft'];
    const srcRank = s => { const i = SRC_ORDER.indexOf(s); return i < 0 ? SRC_ORDER.length : i; };
    const R = { q: '', tier: 'all', round: 'all', hasLineups: false, sel: null };
    window.__tftPage.augTotal = augs.length;
    window.__tftPage.augShown = 0;
    window.__tftPage.augSel = null;

    const patch = TFT.latestPatch(S.man) || S.man.patch_family || '未提供';
    TFT.applyPatchChrome(S.man);
    if (has('kpi')) {
      el('kpi').innerHTML =
        '<span class="kpi-item gold">当前版本 <b>' + TFT.esc(patch) + '</b></span>' +
        '<span class="kpi-item">收录强化 <b>' + TFT.esc(counts.augments_total) + '</b></span>' +
        '<span class="kpi-item">有推荐阵容 <b>' + TFT.esc(counts.with_lineups) + '</b></span>' +
        '<span class="kpi-item">推荐记录 <b>' + TFT.esc(counts.recommendation_entries) + '</b></span>' +
        '<span class="kpi-item">推荐来源 <b>' + TFT.esc((counts.recommendation_sources || []).length) + '</b></span>';
    }
    if (has('cal-grid')) {
      const srcNames = (counts.recommendation_sources || []).map(s => TFT.sourceName(s)).join(' / ');
      el('cal-grid').innerHTML = [
        ['当前版本', TFT.esc(patch) + ' <small>（赛季 S19）</small>'],
        ['收录范围', '官方强化目录 ' + TFT.esc(counts.augments_total) + ' 条 <small>（' + tiers.map(t => TFT.esc(t.label) + ' ' + TFT.esc(t.n)).join(' / ') + '）</small>'],
        ['推荐关系', '由各源「阵容 → 推荐强化」逐条反转为「强化 → 推荐阵容」 <small>（与阵容详情页同一份数据）</small>'],
        ['推荐来源', TFT.esc(srcNames) + ' <small>（源站实际推荐：TFT Labs / LoLCHESS / TFT Academy 策展、DataTFT 阵容详情页、MetaTFT Pro Augments；Tactics.tools / OP.GG 无强化推荐字段，不编造）</small>'],
        ['覆盖情况', '有推荐阵容 ' + TFT.esc(counts.with_lineups) + ' / ' + TFT.esc(counts.augments_total) + ' 条强化 <small>· ' + TFT.esc(counts.recommendation_entries) + ' 条推荐记录 · ' + TFT.esc(counts.recommendation_families) + ' 套阵容</small>'],
        ['分类与阶段', '分类 / 阶段 / 梯队只按源站展示 <small>（TFT Labs 经济·装备·战力与推荐回合；MetaTFT Pro Augments 的 S–D 梯队；其余源无则不补造）</small>'],
        ['未映射条目', '源站另有 ' + TFT.esc(counts.unmapped_entries) + ' 条强化推荐（' + TFT.esc(counts.unmapped_keys) + ' 个未匹配 key）未对应官方目录 <small>，不猜测映射、不计入本页</small>'],
        ['不做排名', '只回答哪些源站把该强化列入了这套阵容的推荐 <small>，不代表强化胜率或强度排名</small>'],
        ['数据更新', '随每日 12:00 采集刷新 <small>· 点右上角看各平台补丁</small>'],
      ].map(([k, v]) => '<div class="cal-card"><div class="k">' + TFT.esc(k) + '</div><div class="v">' + v + '</div></div>').join('');
    }

    if (has('aug-tiers')) {
      el('aug-tiers').innerHTML = '<span class="tier-lbl">等级筛选</span>' +
        '<button type="button" class="chip on" data-atier="all">全部 ' + TFT.esc(counts.augments_total) + '</button>' +
        tiers.map(t => '<button type="button" class="chip" data-atier="' + TFT.esc(t.key) + '"><span class="aug-tier t-' + TFT.esc(t.key) + '">' + TFT.esc(t.short) + '</span>' + TFT.esc(t.label) + ' ' + TFT.esc(t.n) + '</button>').join('');
    }
    const roundSel = el('aug-round');
    if (roundSel) {
      roundSel.innerHTML = '<option value="all">全部回合</option>' +
        (doc.rounds || []).map(r => '<option value="' + TFT.esc(r) + '">' + TFT.esc(r) + '</option>').join('');
    }

    function filtered() {
      const q = R.q.trim().toLowerCase();
      return augs.filter(a => {
        if (R.tier !== 'all' && a.tier !== R.tier) return false;
        if (R.round !== 'all' && !(a.rounds || []).includes(R.round)) return false;
        if (R.hasLineups && !(a.n_lineups > 0)) return false;
        if (q) {
          const hay = ((a.name_cn || '') + ' ' + (a.name_en || '') + ' ' + a.id).toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }

    const STATUS_LABEL = { retired: '已停用', pbe_preview: '测试预览', pbe_archive: '美测档案' };
    function augTitle(a) {
      return a.name_cn + (a.name_en ? ' · ' + a.name_en : '') + ' · ' + (tierShort[a.tier] || a.tier) + '阶' +
        (a.status && STATUS_LABEL[a.status] ? ' · ' + STATUS_LABEL[a.status] : '') +
        ((a.rounds || []).length ? ' · 回合 ' + a.rounds.join(' / ') : '') +
        (a.n_lineups ? ' · ' + a.n_lineups + ' 套推荐阵容' : ' · 暂无推荐阵容');
    }
    function tileHTML(a) {
      const tn = tierShort[a.tier] || a.tier;
      const rtxt = (a.rounds || []).join('/');
      const st = a.status && STATUS_LABEL[a.status]
        ? '<span class="aug-status s-' + TFT.esc(a.status) + '">' + TFT.esc(STATUS_LABEL[a.status]) + '</span>'
        : '';
      return '<button type="button" class="aug-tile' + (a.id === R.sel ? ' on' : '') + (a.status === 'retired' ? ' is-retired' : '') + '" data-aug="' + TFT.esc(a.id) + '" aria-pressed="' + (a.id === R.sel) + '" title="' + TFT.esc(augTitle(a)) + '">' +
        (a.img ? '<img class="aug-ico" src="' + TFT.esc(a.img) + '" alt="" width="30" height="30" loading="lazy" decoding="async" data-fb="强" data-fb-class="aug-ph">' : '<span class="aug-ph">强</span>') +
        '<span class="aug-tile-txt"><span class="aug-tile-name">' + TFT.esc(a.name_cn) + '</span>' +
        '<span class="aug-tile-meta"><span class="aug-tier t-' + TFT.esc(a.tier) + '">' + TFT.esc(tn) + '</span>' + st +
        (rtxt ? '<span class="aug-rt">' + TFT.esc(rtxt) + '</span>' : '') +
        '<span class="aug-n' + (a.n_lineups ? '' : ' zero') + '">' + (a.n_lineups ? a.n_lineups + ' 套' : '暂无') + '</span></span></span></button>';
    }
    function renderGrid() {
      const list = filtered();
      el('aug-grid').innerHTML = list.length ? list.map(tileHTML).join('') : '<div class="empty">没有符合筛选条件的海克斯强化。</div>';
      el('aug-count').textContent = '显示 ' + list.length + ' / ' + augs.length + ' 条';
      window.__tftPage.augShown = list.length;
    }

    let detailDoc = null, detailPromise = null;
    function ensureDetail() {
      if (TFT.data['augment-lineups']) { detailDoc = TFT.data['augment-lineups']; return Promise.resolve(detailDoc); }
      if (!detailPromise) detailPromise = TFT.ensure(['augment-lineups']).then(() => { detailDoc = TFT.data['augment-lineups']; return detailDoc; });
      return detailPromise;
    }

    function recHTML(r) {
      const parts = [TFT.sourceTag(r.source)];
      if (r.tier) parts.push('<span class="al-tag al-tier" title="' + TFT.esc(TFT.sourceName(r.source) + ' 源站强化梯队') + '">' + TFT.esc(r.tier) + ' 级</span>');
      if (r.class && r.class !== '特殊') parts.push('<span class="al-tag al-cls" title="' + TFT.esc(TFT.sourceName(r.source) + ' 源站分类') + '">' + TFT.esc(r.class) + '</span>');
      if (r.stage && r.stage_source === 'source') parts.push('<span class="al-tag al-stg" title="' + TFT.esc(TFT.sourceName(r.source) + ' 源站推荐回合') + '">' + TFT.esc(r.stage) + '</span>');
      if (r.source_comp_name) parts.push('<span class="al-comp" title="源站原阵容名">' + TFT.esc(r.source_comp_name) + '</span>');
      return '<div class="al-rec">' + parts.join('') + '</div>';
    }
    function lineupHTML(e, d) {
      const isUnc = !!e.unclassified;
      const fm = (!isUnc && e.family_id) ? ((d.families || {})[e.family_id] || null) : null;
      const name = isUnc ? e.display_name : ((fm && fm.display_name) || e.family_id);
      let anchor;
      if (isUnc) anchor = 'index.html#unc-' + encodeURIComponent(e.variant_id);
      else if (fm && fm.ranked) anchor = 'index.html#f-' + encodeURIComponent(e.family_id);
      else anchor = 'index.html#u-' + encodeURIComponent(e.family_id);
      const carry = fm && fm.carry && fm.carry.icon
        ? '<span class="carry-wrap c' + (fm.carry.cost || 0) + '"><img class="carry-ico" src="' + TFT.esc(fm.carry.icon) + '" alt="' + TFT.esc(fm.carry.name || '') + '" loading="lazy" decoding="async" data-fb="' + TFT.esc(String(fm.carry.name || '棋').slice(0, 1)) + '" data-fb-class="carry-ico ph"></span>'
        : (isUnc ? '<span class="al-unc-badge">未归类</span>' : '');
      const sub = isUnc
        ? '暂未归类单套攻略 · ' + TFT.esc(e.variant_id)
        : TFT.esc(e.family_id) + ' · ' + (fm && fm.ranked ? '主榜 #' + TFT.esc(fm.rank) : '暂未进入主榜');
      return '<article class="aug-lineup panel">' +
        '<div class="al-head">' + carry +
          '<div class="al-title"><b>' + TFT.esc(name) + '</b><div class="al-sub">' + sub + '</div></div>' +
          '<a class="v-link al-link" href="' + TFT.esc(anchor) + '">' + (isUnc ? '查看原棋盘' : '查看阵容详情') + '</a>' +
        '</div>' +
        '<div class="al-recs">' + (e.recs || []).map(recHTML).join('') + '</div>' +
      '</article>';
    }
    function panelHeadHTML(a, desc) {
      const tn = tierLabel[a.tier] || a.tier;
      const rtxt = (a.rounds || []).join(' / ');
      const st = a.status && STATUS_LABEL[a.status]
        ? ' <span class="aug-status s-' + TFT.esc(a.status) + '">' + TFT.esc(STATUS_LABEL[a.status]) + '</span>'
        : '';
      return '<div class="aug-panel-head panel">' +
        (a.img ? '<img class="aug-big-ico" src="' + TFT.esc(a.img) + '" alt="" width="54" height="54" loading="lazy" decoding="async" data-fb="强" data-fb-class="aug-ph">' : '<span class="aug-ph">强</span>') +
        '<div class="aug-big-txt"><div class="aug-big-title">' + TFT.esc(a.name_cn) +
          ' <span class="aug-tier t-' + TFT.esc(a.tier) + '">' + TFT.esc(tn) + '</span>' + st +
          (rtxt ? ' <span class="aug-rt">回合 ' + TFT.esc(rtxt) + '</span>' : '') +
        '</div>' +
        '<div class="aug-big-sub">' + (a.name_en ? TFT.esc(a.name_en) + ' · ' : '') + '<span class="mono">' + TFT.esc(a.id) + '</span></div>' +
        (desc ? '<div class="aug-big-desc">' + TFT.esc(desc) + '</div>' : '') +
        '</div></div>';
    }

    let panelToken = 0;
    async function selectAug(id, fromHash) {
      const a = augs.find(x => x.id === id);
      if (!a) return;
      R.sel = id;
      window.__tftPage.augSel = id;
      const tiles = document.querySelectorAll('#aug-grid .aug-tile');
      for (let i = 0; i < tiles.length; i++) {
        const on = tiles[i].getAttribute('data-aug') === id;
        tiles[i].classList.toggle('on', on);
        tiles[i].setAttribute('aria-pressed', String(on));
      }
      if (!fromHash) {
        const want = '#a=' + encodeURIComponent(id);
        if (location.hash !== want) {
          try { history.replaceState(null, '', location.pathname + location.search + want); } catch (e) {}
        }
      }
      const panel = el('aug-panel');
      if (!panel) return;
      const token = ++panelToken;
      panel.innerHTML = panelHeadHTML(a, '') + '<div class="small aug-loading">正在加载该强化的推荐阵容…</div>';
      let d;
      try { d = await ensureDetail(); }
      catch (err) {
        if (token === panelToken) panel.innerHTML = panelHeadHTML(a, '') + '<div class="small aug-loading" style="color:var(--danger)">推荐阵容数据加载失败：' + TFT.esc((err && err.message) || String(err)) + '</div>';
        return;
      }
      if (token !== panelToken) return;
      const desc = (d.descriptions || {})[id] || '';
      const lineups = (d.by_augment || {})[id] || [];
      let body;
      if (!lineups.length) {
        body = '<div class="empty panel aug-empty-panel">已接入的数据源都没有把「' + TFT.esc(a.name_cn) + '」列入任何阵容的推荐强化。<br>本页只展示源站实际推荐，不做推测或补造；可打开上方「仅有推荐阵容」只看有推荐的强化。</div>';
      } else {
        const srcSet = new Set();
        let nRecs = 0;
        for (const e of lineups) {
          nRecs += (e.recs || []).length;
          for (const s of (e.sources || [])) srcSet.add(s);
        }
        const srcs = [...srcSet].sort((x, y) => srcRank(x) - srcRank(y)).map(s => TFT.sourceTag(s)).join(' ');
        body = '<div class="aug-sum"><b>' + TFT.esc(lineups.length) + ' 套推荐阵容</b><span class="sep">·</span>' + TFT.esc(nRecs) + ' 条源站推荐记录<span class="sep">·</span>来源 ' + srcs + '</div>' +
          '<div class="aug-lineup-list">' + lineups.map(e => lineupHTML(e, d)).join('') + '</div>';
      }
      panel.innerHTML = panelHeadHTML(a, desc) + body;
    }

    if (has('aug-tiers')) {
      el('aug-tiers').addEventListener('click', e => {
        const b = e.target.closest ? e.target.closest('.chip') : null;
        if (!b) return;
        R.tier = b.dataset.atier;
        el('aug-tiers').querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b));
        renderGrid();
      });
    }
    const qInput = el('aug-q');
    if (qInput) qInput.addEventListener('input', TFT.debounce(() => { R.q = qInput.value; renderGrid(); }, 120));
    if (roundSel) roundSel.addEventListener('change', () => { R.round = roundSel.value; renderGrid(); });
    const hasBtn = el('aug-has');
    if (hasBtn) hasBtn.addEventListener('click', () => {
      R.hasLineups = !R.hasLineups;
      hasBtn.classList.toggle('on', R.hasLineups);
      hasBtn.setAttribute('aria-pressed', String(R.hasLineups));
      renderGrid();
    });
    const grid = el('aug-grid');
    if (grid) grid.addEventListener('click', e => {
      const b = e.target.closest ? e.target.closest('.aug-tile') : null;
      if (b) selectAug(b.getAttribute('data-aug'));
    });
    window.addEventListener('hashchange', () => {
      const m = /[#&]a=([^&]+)/.exec(location.hash);
      const key = m ? decodeURIComponent(m[1]) : '';
      if (key && key !== R.sel && augs.some(x => x.id === key)) selectAug(key, true);
    });

    renderGrid();
    const m0 = /[#&]a=([^&]+)/.exec(location.hash);
    const initId = m0 ? decodeURIComponent(m0[1]) : '';
    const first = filtered()[0] || augs[0];
    if (initId && augs.some(x => x.id === initId)) selectAug(initId, true);
    else if (first) selectAug(first.id, true);
  }

  TFT.pages = { boot };
})();