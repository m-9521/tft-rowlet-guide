/* 每日简报页（brief.html）· 按日期与批次归档展示每日 3 套全球热门阵容 */
(function () {
  const el = id => document.getElementById(id);
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const URL_RE = /^https?:\/\/\S+$/i;
  const SRC_ORDER = ['datatft', 'tactics', 'opgg', 'metatft', 'tftlabs', 'lolchess', 'tftacademy'];

  let state = {
    index: null,
    dates: [],
    itemsByDate: new Map(),
    currentDate: null,
    currentBatchNum: null,
    currentDayBatches: [],
    batchCount: 0
  };

  function validDate(s) {
    if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
    const parts = s.split('-').map(Number);
    const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return d.getUTCFullYear() === parts[0] && d.getUTCMonth() === parts[1] - 1 && d.getUTCDate() === parts[2];
  }

  function safeUrl(u) {
    if (typeof u !== 'string') return '';
    const t = u.trim();
    if (!t || !URL_RE.test(t)) return '';
    return t;
  }

  function queryDate() {
    try {
      const p = new URLSearchParams(location.search);
      return p.get('date') || '';
    } catch (e) {
      return '';
    }
  }

  function queryBatch() {
    try {
      const raw = new URLSearchParams(location.search).get('batch');
      if (!raw || !/^\d+$/.test(raw)) return null;
      const n = parseInt(raw, 10);
      return n > 0 ? n : null;
    } catch (e) {
      return null;
    }
  }

  function setUrlDate(dateStr, batchNum, showBatch, replace) {
    try {
      const url = new URL(location.href);
      if (dateStr) url.searchParams.set('date', dateStr);
      else url.searchParams.delete('date');
      if (showBatch && batchNum) url.searchParams.set('batch', String(batchNum));
      else url.searchParams.delete('batch');
      const next = url.pathname + url.search + url.hash;
      if (replace) history.replaceState({ date: dateStr, batch: batchNum }, '', next);
      else history.pushState({ date: dateStr, batch: batchNum }, '', next);
    } catch (e) {}
  }

  function formatBatchTime(iso) {
    if (!iso || typeof iso !== 'string') return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    try {
      return d.toLocaleTimeString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      });
    } catch (e) {
      const m = iso.match(/T(\d{2}:\d{2})/);
      return m ? m[1] : '';
    }
  }

  function normalizeBatches(data) {
    if (!data || typeof data !== 'object') return [];
    if (Array.isArray(data.batches) && data.batches.length) {
      return data.batches
        .filter(b => b && Array.isArray(b.comps) && b.comps.length)
        .map((b, i) => ({
          batch: (typeof b.batch === 'number' && b.batch > 0) ? b.batch : (i + 1),
          received_at: b.received_at || b.updated_at || data.updated_at || '',
          patch: b.patch || '',
          updated_at: b.updated_at || '',
          summary: b.summary || '',
          comps: b.comps
        }));
    }
    if (Array.isArray(data.comps) && data.comps.length) {
      return [{
        batch: 1,
        received_at: data.updated_at || '',
        patch: data.patch || '',
        updated_at: data.updated_at || '',
        summary: data.summary || '',
        comps: data.comps
      }];
    }
    return [];
  }

  function formatStrategy(text) {
    const raw = String(text == null ? '' : text).replace(/\r\n/g, '\n').trim();
    if (!raw) return '<p>—</p>';
    const blocks = raw.split(/\n{2,}/).map(b => b.trim()).filter(Boolean);
    return blocks.map(b => '<p>' + TFT.esc(b) + '</p>').join('');
  }

  function formatUpdated(iso) {
    if (!iso || typeof iso !== 'string') return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    try {
      return d.toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).replace(/\//g, '-') + ' 北京';
    } catch (e) {
      return iso.replace('T', ' ').slice(0, 16);
    }
  }

  function renderTopChrome(man) {
    if (!man) return;
    const patch = TFT.latestPatch(man) || man.patch_family || '未提供';
    const pill = el('ver-pill-label');
    if (pill) pill.textContent = patch;
    TFT.applyPatchChrome(man);
    const body = el('src-ver-body');
    if (body) {
      const srcs = man.sources || {};
      body.innerHTML = SRC_ORDER.filter(s => srcs[s]).map(s =>
        '<div class="src-ver-row"><span class="src-ver-name">' + TFT.esc(TFT.sourceName(s)) + '</span>' +
        '<span class="src-ver-patch">' + TFT.esc(srcs[s].patch || '版本未提供') + '</span></div>'
      ).join('') + '<div class="src-ver-note">每日 12:00（北京时间）自动拉取各平台最新数据。</div>';
    }
    TFT.renderFooter('<div><b>简报说明</b>：本页按日期归档展示每日推送的 3 套全球热门阵容，支持同日多期切换查看，与综合榜单独立存储。</div>');
  }

  function renderControls(selectedDate) {
    const sel = el('brief-date-sel');
    const chips = el('brief-date-chips');
    const dates = state.dates.slice();
    if (selectedDate && validDate(selectedDate) && !dates.includes(selectedDate)) {
      dates.unshift(selectedDate);
    }

    if (sel) {
      if (!dates.length) {
        sel.innerHTML = '<option value="">暂无归档日期</option>';
        sel.disabled = true;
      } else {
        sel.disabled = false;
        sel.innerHTML = dates.map(d => {
          const meta = state.itemsByDate.get(d);
          const tagParts = [];
          if (meta && meta.patch) tagParts.push('Patch ' + meta.patch);
          if (meta && meta.batch_count > 1) tagParts.push(meta.batch_count + ' 期');
          const tag = tagParts.length ? '（' + tagParts.join(' · ') + '）' : '';
          return '<option value="' + TFT.esc(d) + '"' + (d === selectedDate ? ' selected' : '') + '>' + TFT.esc(d + tag) + '</option>';
        }).join('');
      }
    }

    if (chips) {
      chips.innerHTML = dates.slice(0, 14).map(d =>
        '<button type="button" role="tab" class="brief-date-chip' + (d === selectedDate ? ' on' : '') + '" data-date="' + TFT.esc(d) + '" aria-selected="' + (d === selectedDate ? 'true' : 'false') + '">' + TFT.esc(d) + '</button>'
      ).join('');
    }
  }

  function renderBatchControls(batches, selectedBatchNum) {
    const row = el('brief-batch-row');
    const chips = el('brief-batch-chips');
    if (!row || !chips) return;
    if (!Array.isArray(batches) || batches.length <= 1) {
      row.hidden = true;
      chips.innerHTML = '';
      return;
    }
    row.hidden = false;
    const desc = batches.slice().reverse();
    chips.innerHTML = desc.map(b => {
      const tm = formatBatchTime(b.received_at || b.updated_at);
      const label = '第 ' + b.batch + ' 批' + (tm ? ' · ' + tm : '');
      const on = b.batch === selectedBatchNum;
      return '<button type="button" role="tab" class="brief-batch-chip' + (on ? ' on' : '') + '" data-batch="' + b.batch + '" aria-selected="' + (on ? 'true' : 'false') + '">' + TFT.esc(label) + '</button>';
    }).join('');
  }

  function renderMeta(brief, dateStr, batchInfo) {
    const pills = el('brief-meta-pills');
    const sumBox = el('brief-summary');
    if (pills) {
      const parts = [];
      if (dateStr) parts.push('<span class="brief-pill date">日期 ' + TFT.esc(dateStr) + '</span>');
      if (batchInfo && batchInfo.total > 1) {
        parts.push('<span class="brief-pill">第 ' + batchInfo.current + ' / ' + batchInfo.total + ' 批</span>');
      }
      if (brief && brief.patch) parts.push('<span class="brief-pill patch">Patch ' + TFT.esc(brief.patch) + '</span>');
      if (brief && (brief.updated_at || brief.received_at)) {
        parts.push('<span class="brief-pill">更新 ' + TFT.esc(formatUpdated(brief.updated_at || brief.received_at)) + '</span>');
      }
      pills.innerHTML = parts.join('');
    }
    if (sumBox) {
      const sum = brief && typeof brief.summary === 'string' ? brief.summary.trim() : '';
      if (sum) {
        sumBox.hidden = false;
        sumBox.innerHTML = '<span class="brief-summary-tag">环境速览</span><p class="brief-summary-text">' + TFT.esc(sum) + '</p>';
      } else {
        sumBox.hidden = true;
        sumBox.innerHTML = '';
      }
    }
  }

  function renderEmpty(dateStr, reason) {
    state.currentDayBatches = [];
    state.currentBatchNum = null;
    state.batchCount = 0;
    renderBatchControls([], null);
    renderMeta(null, dateStr, null);
    const box = el('brief-content');
    if (box) {
      box.innerHTML =
        '<div class="brief-empty panel">' +
          '<h2 class="brief-empty-title">当日简报暂未同步</h2>' +
          '<p class="brief-empty-desc">' + TFT.esc(reason || (dateStr ? '未找到 ' + dateStr + ' 的简报记录，请稍后刷新或切换其他归档日期。' : '暂未收到已归档的每日简报，请稍后刷新查看。')) + '</p>' +
        '</div>';
    }
    window.__tftPage = { ready: true, page: 'brief', date: dateStr || null, batch: null, batchCount: 0, count: 0, empty: true };
  }

  function renderBrief(brief, dateStr, batchInfo) {
    const comps = brief && Array.isArray(brief.comps) ? brief.comps : [];
    if (!comps.length) {
      renderEmpty(dateStr, null);
      return;
    }
    renderMeta(brief, dateStr, batchInfo);
    const box = el('brief-content');
    if (!box) return;

    box.innerHTML = '<div class="brief-list">' + comps.map((c, idx) => {
      const num = String(idx + 1).padStart(2, '0');
      const url = safeUrl(c.source_url);
      const foot = url
        ? '<div class="brief-card-foot"><a class="brief-src-link" href="' + TFT.esc(url) + '" target="_blank" rel="noopener noreferrer">查看来源详情 ↗</a></div>'
        : '';
      return (
        '<article class="brief-card" data-brief-idx="' + (idx + 1) + '">' +
          '<div class="brief-card-head">' +
            '<span class="brief-idx">' + num + '</span>' +
            '<span class="brief-card-sub">全球热门阵容 · 第 ' + (idx + 1) + ' 套</span>' +
          '</div>' +
          '<div class="brief-sections">' +
            '<section class="brief-field brief-field-name">' +
              '<h3 class="brief-field-label">阵容名</h3>' +
              '<h2 class="brief-comp-title">' + TFT.esc(c.name || '—') + '</h2>' +
            '</section>' +
            '<section class="brief-field">' +
              '<h3 class="brief-field-label">阵容组成</h3>' +
              '<p class="brief-field-body">' + TFT.esc(c.units || '—') + '</p>' +
            '</section>' +
            '<section class="brief-field">' +
              '<h3 class="brief-field-label">主要棋子装备</h3>' +
              '<p class="brief-field-body">' + TFT.esc(c.items || '—') + '</p>' +
            '</section>' +
            '<section class="brief-field">' +
              '<h3 class="brief-field-label">阵容思路</h3>' +
              '<div class="brief-strategy-body">' + formatStrategy(c.strategy) + '</div>' +
            '</section>' +
          '</div>' +
          foot +
        '</article>'
      );
    }).join('') + '</div>';

    window.__tftPage = {
      ready: true,
      page: 'brief',
      date: dateStr || null,
      batch: batchInfo ? batchInfo.current : 1,
      batchCount: batchInfo ? batchInfo.total : 1,
      count: comps.length,
      empty: false
    };
  }

  function selectBatch(batchNum, opts) {
    const options = opts || {};
    const batches = state.currentDayBatches;
    if (!batches.length) return;
    let target = batches.find(b => b.batch === batchNum);
    if (!target) target = batches[batches.length - 1];
    state.currentBatchNum = target.batch;
    renderBatchControls(batches, target.batch);
    renderBrief(target, state.currentDate, { current: target.batch, total: batches.length });
    if (options.updateUrl) {
      setUrlDate(state.currentDate, target.batch, batches.length > 1, !!options.replaceUrl);
    }
  }

  async function loadDate(dateStr, opts) {
    const options = opts || {};
    state.currentDate = dateStr || null;
    state.currentBatchNum = null;
    state.currentDayBatches = [];
    state.batchCount = 0;
    renderControls(dateStr);
    renderBatchControls([], null);
    if (options.updateUrl) setUrlDate(dateStr, null, false, !!options.replaceUrl);

    if (!dateStr || !validDate(dateStr)) {
      renderEmpty(dateStr, dateStr ? '日期参数格式无效（需为 YYYY-MM-DD），当日简报暂未同步。' : '暂未收到已归档的每日简报，请稍后刷新查看。');
      return;
    }

    const box = el('brief-content');
    if (box) box.innerHTML = '<div class="brief-empty panel">正在加载 ' + TFT.esc(dateStr) + ' 简报…</div>';

    try {
      const r = await fetch('data/briefs/' + encodeURIComponent(dateStr) + '.json', { cache: 'no-store' });
      if (!r.ok) {
        renderEmpty(dateStr, null);
        return;
      }
      const data = await r.json();
      const batches = normalizeBatches(data);
      if (!batches.length) {
        renderEmpty(dateStr, null);
        return;
      }
      state.currentDayBatches = batches;
      state.batchCount = batches.length;
      const desired = typeof options.batch === 'number' ? options.batch : null;
      selectBatch(desired, { updateUrl: !!options.updateUrl && batches.length > 1, replaceUrl: true });
    } catch (e) {
      renderEmpty(dateStr, null);
    }
  }

  async function init() {
    window.__tftPage = { ready: false, page: 'brief', date: null, count: 0 };

    // 顶栏版本与页脚信息非阻塞加载，失败不影响简报本体
    TFT.tryLoad('manifest').then(man => renderTopChrome(man));

    const sel = el('brief-date-sel');
    if (sel) {
      sel.addEventListener('change', () => {
        if (sel.value) loadDate(sel.value, { updateUrl: true, replaceUrl: false });
      });
    }
    const chips = el('brief-date-chips');
    if (chips) {
      chips.addEventListener('click', e => {
        const btn = e.target.closest ? e.target.closest('.brief-date-chip[data-date]') : null;
        if (!btn) return;
        const d = btn.getAttribute('data-date');
        if (d && d !== state.currentDate) loadDate(d, { updateUrl: true, replaceUrl: false });
      });
    }
    const batchChips = el('brief-batch-chips');
    if (batchChips) {
      batchChips.addEventListener('click', e => {
        const btn = e.target.closest ? e.target.closest('.brief-batch-chip[data-batch]') : null;
        if (!btn) return;
        const bn = parseInt(btn.getAttribute('data-batch'), 10);
        if (bn > 0 && bn !== state.currentBatchNum) selectBatch(bn, { updateUrl: true, replaceUrl: false });
      });
    }
    window.addEventListener('popstate', () => {
      const qd = queryDate();
      const qb = queryBatch();
      const target = qd || (state.dates[0] || '');
      if (target !== state.currentDate) loadDate(target, { updateUrl: false, batch: qb });
      else if (qb !== state.currentBatchNum) selectBatch(qb, { updateUrl: false });
    });

    try {
      const r = await fetch('data/daily_briefs.json', { cache: 'no-store' });
      if (r.ok) {
        const idx = await r.json();
        state.index = idx;
        const items = Array.isArray(idx && idx.items) ? idx.items : [];
        const dates = [];
        for (const it of items) {
          if (it && validDate(it.date)) {
            state.itemsByDate.set(it.date, it);
            dates.push(it.date);
          }
        }
        if (!dates.length && Array.isArray(idx && idx.dates)) {
          for (const d of idx.dates) if (validDate(d)) dates.push(d);
        }
        state.dates = [...new Set(dates)].sort().reverse();
      }
    } catch (e) {
      // 索引加载失败时若 URL 带了 ?date= 仍尝试直读单日 JSON
    }

    const qd = queryDate();
    const qb = queryBatch();
    if (qd) {
      await loadDate(qd, { updateUrl: false, batch: qb });
    } else if (state.dates.length) {
      await loadDate(state.dates[0], { updateUrl: false, batch: qb });
    } else {
      renderControls('');
      renderEmpty('', '暂未收到已归档的每日简报，请稍后刷新查看。');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
