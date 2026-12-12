/* Token Launch Radar — static page logic. No framework, no fetch, no external requests. */
(() => {
  'use strict';

  const state = { q: '', category: '', chain: '', slug: '', sort: 'rank', dir: 'asc' };
  const SORT_FIELDS = new Set([
    'rank',
    'name',
    'category',
    'chains',
    'tvl_usd',
    'change_7d',
    'implied_value_usd',
    'implied_fdv_usd',
    'expected_value_usd',
    'confidence',
    'score',
  ]);
  const SORT_DEFAULT_DIR = {
    rank: 'asc',
    name: 'asc',
    category: 'asc',
    chains: 'asc',
    tvl_usd: 'desc',
    change_7d: 'desc',
    implied_value_usd: 'desc',
    implied_fdv_usd: 'desc',
    expected_value_usd: 'desc',
    confidence: 'desc',
    score: 'desc',
  };

  let board = null;
  let rows = [];
  let bySlug = new Map();

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const esc = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (character) => {
      switch (character) {
        case '&': return '&amp;';
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '"': return '&quot;';
        default: return '&#39;';
      }
    });

  const usdFull = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  });

  function fmtCompact(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '—';
    const absolute = Math.abs(number);
    const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
    for (const [size, suffix] of units) {
      if (absolute >= size) {
        const scaled = number / size;
        const digits = Math.abs(scaled) >= 100 ? 0 : Math.abs(scaled) >= 10 ? 1 : 2;
        let text = scaled.toFixed(digits);
        if (text.includes('.')) text = text.replace(/\.?0+$/, '');
        return `$${text}${suffix}`;
      }
    }
    return `$${Math.round(number).toLocaleString('en-US')}`;
  }

  function fmtUsd(value) {
    const number = Number(value);
    return Number.isFinite(number) ? usdFull.format(Math.round(number)) : '—';
  }

  function fmtPct(value) {
    if (value === null || value === undefined || value === '') return '—';
    const number = Number(value);
    if (!Number.isFinite(number)) return '—';
    return `${number > 0 ? '+' : ''}${number.toFixed(1)}%`;
  }

  function pctClass(value) {
    if (value === null || value === undefined || value === '') return 'flat';
    const number = Number(value);
    if (!Number.isFinite(number) || number === 0) return 'flat';
    return number > 0 ? 'up' : 'down';
  }

  function normalizeRow(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const slug = String(raw.slug ?? '');
    if (!slug) return null;
    const change = raw.change_7d === null || raw.change_7d === undefined ? null : Number(raw.change_7d);
    return {
      rank: Number(raw.rank) || 0,
      slug,
      name: String(raw.name ?? slug),
      category: raw.category === null || raw.category === undefined ? null : String(raw.category),
      chains: Array.isArray(raw.chains) ? raw.chains.map(String) : [],
      tvl_usd: Number(raw.tvl_usd) || 0,
      change_7d: Number.isFinite(change) ? change : null,
      has_token: Boolean(raw.has_token),
      watchlist: Boolean(raw.watchlist),
      implied_value_usd: Number(raw.implied_value_usd) || 0,
      implied_fdv_usd: Number(raw.implied_fdv_usd) || 0,
      airdrop_pool_usd: Number(raw.airdrop_pool_usd) || 0,
      est_participants: Number(raw.est_participants) || 0,
      expected_value_usd: Number(raw.expected_value_usd) || 0,
      confidence: Number(raw.confidence) || 0,
      score: Number(raw.score) || 0,
      farm_steps: Array.isArray(raw.farm_steps) ? raw.farm_steps.map(String) : [],
    };
  }

  function readQuery() {
    const params = new URLSearchParams(window.location.search);
    state.q = params.get('q') ?? '';
    state.category = params.get('category') ?? '';
    state.chain = params.get('chain') ?? '';
    state.slug = params.get('slug') ?? '';
    const sort = params.get('sort');
    if (sort !== null && SORT_FIELDS.has(sort)) {
      state.sort = sort;
      state.dir = SORT_DEFAULT_DIR[sort] ?? 'desc';
    }
    const direction = params.get('dir');
    if (direction === 'asc' || direction === 'desc') state.dir = direction;
  }

  function syncUrl() {
    const params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category) params.set('category', state.category);
    if (state.chain) params.set('chain', state.chain);
    if (state.slug) params.set('slug', state.slug);
    if (state.sort !== 'rank' || state.dir !== 'asc') {
      params.set('sort', state.sort);
      params.set('dir', state.dir);
    }
    const query = params.toString();
    try {
      window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    } catch {
      /* A file:// page can refuse history replacement; the controls still work without it. */
    }
  }

  function statBlock(label, value, modifier) {
    return `<div class="stat ${modifier || ''}"><span class="stat-label">${esc(label)}</span><span class="stat-value">${esc(value)}</span></div>`;
  }

  function renderHeader() {
    const meta = board.meta || {};
    const scanned = Number.isFinite(Number(meta.protocols_scanned)) ? Number(meta.protocols_scanned) : rows.length;
    const preToken = Number.isFinite(Number(meta.pre_token_found))
      ? Number(meta.pre_token_found)
      : rows.filter((row) => !row.has_token).length;
    const watchlist = Number.isFinite(Number(meta.watchlist_size))
      ? Number(meta.watchlist_size)
      : rows.filter((row) => row.watchlist).length;
    const pool = Number.isFinite(Number(meta.total_implied_airdrop_pool_usd))
      ? Number(meta.total_implied_airdrop_pool_usd)
      : rows.reduce((sum, row) => sum + row.airdrop_pool_usd, 0);

    $('#snapshot-date').textContent = board.generated_from?.as_of ?? 'unknown date';
    $('#stats').innerHTML = [
      statBlock('Protocols scanned', scanned.toLocaleString('en-US'), ''),
      statBlock('Pre-token found', preToken.toLocaleString('en-US'), 'accent'),
      statBlock('Watchlist', watchlist.toLocaleString('en-US'), 'warm'),
      statBlock('Board airdrop pool', fmtCompact(pool), 'accent'),
    ].join('');

    const source = board.generated_from?.source ?? 'local snapshot';
    const sourceNode = $('#data-source');
    sourceNode.textContent = `Data: ${source}`;
    sourceNode.title = source;
  }

  function fillSelect(select, allLabel, values, selected) {
    const list = values.slice();
    if (selected && !list.includes(selected)) list.push(selected);
    select.innerHTML =
      `<option value="">${esc(allLabel)}</option>` +
      list.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join('');
    select.value = selected;
  }

  function populateControls() {
    const categories = Array.from(new Set(rows.map((row) => row.category).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b),
    );
    const chains = Array.from(new Set(rows.flatMap((row) => row.chains))).sort((a, b) => a.localeCompare(b));
    fillSelect($('#category'), 'All categories', categories, state.category);
    fillSelect($('#chain'), 'All chains', chains, state.chain);
    $('#search').value = state.q;
  }

  function sortValue(row, field) {
    switch (field) {
      case 'name': return row.name.toLowerCase();
      case 'category': return (row.category ?? '').toLowerCase();
      case 'chains': return (row.chains[0] ?? '').toLowerCase();
      case 'change_7d': return row.change_7d === null ? Number.NEGATIVE_INFINITY : row.change_7d;
      default: return Number(row[field]);
    }
  }

  function compareRows(a, b) {
    const left = sortValue(a, state.sort);
    const right = sortValue(b, state.sort);
    let comparison;
    if (typeof left === 'string' || typeof right === 'string') {
      const l = String(left);
      const r = String(right);
      comparison = l < r ? -1 : l > r ? 1 : 0;
    } else {
      comparison = left > right ? 1 : left < right ? -1 : 0;
    }
    if (comparison === 0) comparison = a.rank - b.rank;
    return state.dir === 'asc' ? comparison : -comparison;
  }

  function filteredRows() {
    const query = state.q.trim().toLowerCase();
    return rows
      .filter((row) => {
        if (state.category && row.category !== state.category) return false;
        if (state.chain && !row.chains.includes(state.chain)) return false;
        if (query) {
          const haystack = [row.name, row.slug, row.category ?? '', ...row.chains].join(' ').toLowerCase();
          if (!haystack.includes(query)) return false;
        }
        return true;
      })
      .sort(compareRows);
  }

  function updateSortHeaders() {
    $$('#board-table thead th[data-sort]').forEach((header) => {
      const field = header.getAttribute('data-sort');
      const active = field === state.sort;
      header.classList.toggle('is-sorted', active);
      header.classList.toggle('asc', active && state.dir === 'asc');
      header.classList.toggle('desc', active && state.dir === 'desc');
      header.setAttribute('aria-sort', active ? (state.dir === 'asc' ? 'ascending' : 'descending') : 'none');
    });
  }

  function rowHtml(row) {
    const watch = row.watchlist ? '<span class="badge">WATCH</span>' : '';
    const chains = row.chains.slice(0, 2).map((chain) => `<span class="chain">${esc(chain)}</span>`).join('');
    const extra = row.chains.length > 2 ? `<span class="chain more">+${row.chains.length - 2}</span>` : '';
    const confidence = Math.max(0, Math.min(1, Number(row.confidence) || 0));
    const selected = row.slug === state.slug;
    return `<tr data-slug="${esc(row.slug)}" tabindex="0" aria-selected="${selected}" class="${selected ? 'is-selected' : ''}">
      <td class="rank ${row.rank <= 3 ? 'top' : ''}">${row.rank}</td>
      <td>
        <span class="proto-name"><span>${esc(row.name)}</span>${watch}</span>
        <span class="proto-slug">${esc(row.slug)}</span>
      </td>
      <td><span class="category-pill">${esc(row.category ?? 'Uncategorised')}</span></td>
      <td><span class="chain-list">${chains}${extra}</span></td>
      <td class="num">${fmtCompact(row.tvl_usd)}</td>
      <td class="num ${pctClass(row.change_7d)}">${fmtPct(row.change_7d)}</td>
      <td class="num">${fmtCompact(row.implied_fdv_usd)}</td>
      <td class="num ev">${fmtUsd(row.expected_value_usd)}</td>
      <td>
        <span class="conf" title="Confidence ${confidence.toFixed(2)}">
          <span class="conf-track"><span class="conf-fill" style="width:${Math.round(confidence * 100)}%"></span></span>
          <span class="conf-val">${confidence.toFixed(2)}</span>
        </span>
      </td>
      <td class="num score">${Number(row.score).toFixed(2)}</td>
    </tr>`;
  }

  function renderBoard() {
    const visible = filteredRows();
    const body = $('#board-body');
    if (visible.length === 0) {
      body.innerHTML =
        '<tr><td colspan="10" class="empty">No protocol matches these filters. Clear the search, category or chain to see the board again.</td></tr>';
    } else {
      body.innerHTML = visible.map(rowHtml).join('');
    }
    $('#result-count').textContent = `${visible.length.toLocaleString('en-US')} shown · ${rows.length.toLocaleString('en-US')} ranked`;
    updateSortHeaders();
    const wrap = $('.table-wrap');
    if (wrap) wrap.scrollTop = 0;
  }

  function highlightSelection() {
    $$('#board-body tr[data-slug]').forEach((row) => {
      const selected = row.getAttribute('data-slug') === state.slug;
      row.classList.toggle('is-selected', selected);
      row.setAttribute('aria-selected', String(selected));
    });
  }

  function metric(label, value, modifier) {
    return `<div class="metric"><span class="metric-label">${esc(label)}</span><span class="metric-value ${modifier || ''}">${esc(value)}</span></div>`;
  }

  function renderDetail(row) {
    const steps = row.farm_steps;
    const confidence = Math.max(0, Math.min(1, Number(row.confidence) || 0));
    const chains = row.chains.map((chain) => `<span class="chain">${esc(chain)}</span>`).join('');
    const watch = row.watchlist ? '<span class="badge">WATCHLIST</span>' : '';
    const tokenState = row.has_token
      ? '<span class="token-state live">TOKEN RECORDED</span>'
      : '<span class="token-state">NO TOKEN RECORDED</span>';
    const checklist = steps
      .map((step, index) => {
        const last = index === steps.length - 1;
        return `<li class="step${last ? ' risk' : ''}">
          <span class="step-num">${String(index + 1).padStart(2, '0')}</span>
          <p>${esc(step)}</p>
        </li>`;
      })
      .join('');

    $('#detail').innerHTML = `<div class="detail-inner">
      <div class="detail-top">
        <span class="detail-rank">Rank #${row.rank} of ${rows.length}</span>
        <button class="detail-close" type="button" data-close aria-label="Close detail">×</button>
      </div>
      <h2 class="detail-name">${esc(row.name)}</h2>
      <p class="detail-slug">${esc(row.slug)}</p>
      <div class="detail-badges">
        <span class="category-pill">${esc(row.category ?? 'Uncategorised')}</span>
        ${tokenState}
        ${watch}
      </div>
      <div class="detail-chain-row">${chains || '<span class="chain">—</span>'}</div>
      <div class="detail-metrics">
        ${metric('TVL', fmtCompact(row.tvl_usd))}
        ${metric('Implied FDV', fmtCompact(row.implied_fdv_usd))}
        ${metric('Airdrop pool', fmtCompact(row.airdrop_pool_usd))}
        ${metric('Est. farmers', Number(row.est_participants).toLocaleString('en-US'))}
        ${metric('EV / farmer', fmtUsd(row.expected_value_usd), 'mint')}
        ${metric('Confidence', `${Math.round(confidence * 100)}%`)}
        ${metric('Score', Number(row.score).toFixed(2), 'mint')}
        ${metric('7d TVL change', fmtPct(row.change_7d))}
      </div>
      <div class="detail-section-head">
        <h3>Farm checklist</h3>
        <span>${steps.length} steps</span>
      </div>
      <p class="detail-lede">A practical sequence for this protocol, not a promise of a launch or a payout.</p>
      <ol class="checklist">${checklist}</ol>
      <p class="detail-note">Nothing here is guaranteed. A token or airdrop may never happen, and farming can lose money. Do your own research and never lock up funds you cannot afford to lose.</p>
    </div>`;
    $('#detail').hidden = false;
    $('#detail').scrollTop = 0;
    document.title = `${row.name} — Token Launch Radar`;
  }

  function openDetail(slug, updateUrl) {
    const row = bySlug.get(slug);
    if (!row) {
      state.slug = '';
      return false;
    }
    state.slug = slug;
    if (updateUrl !== false) syncUrl();
    renderDetail(row);
    highlightSelection();
    return true;
  }

  function closeDetail() {
    state.slug = '';
    $('#detail').hidden = true;
    $('#detail').innerHTML = '';
    document.title = 'Token Launch Radar';
    syncUrl();
    highlightSelection();
  }

  function sortBy(field) {
    if (!SORT_FIELDS.has(field)) return;
    if (state.sort === field) {
      state.dir = state.dir === 'asc' ? 'desc' : 'asc';
    } else {
      state.sort = field;
      state.dir = SORT_DEFAULT_DIR[field] ?? 'desc';
    }
    renderBoard();
    syncUrl();
  }

  function resetBoard() {
    state.q = '';
    state.category = '';
    state.chain = '';
    state.slug = '';
    state.sort = 'rank';
    state.dir = 'asc';
    $('#search').value = '';
    $('#category').value = '';
    $('#chain').value = '';
    $('#detail').hidden = true;
    $('#detail').innerHTML = '';
    document.title = 'Token Launch Radar';
    renderBoard();
    syncUrl();
  }

  function attachEvents() {
    $('#search').addEventListener('input', (event) => {
      state.q = event.target.value;
      renderBoard();
      syncUrl();
    });
    $('#category').addEventListener('change', (event) => {
      state.category = event.target.value;
      renderBoard();
      syncUrl();
    });
    $('#chain').addEventListener('change', (event) => {
      state.chain = event.target.value;
      renderBoard();
      syncUrl();
    });
    $('#reset').addEventListener('click', resetBoard);

    $('#board-body').addEventListener('click', (event) => {
      const row = event.target.closest('tr[data-slug]');
      if (row) openDetail(row.getAttribute('data-slug'));
    });
    $('#board-body').addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const row = event.target.closest('tr[data-slug]');
      if (row) {
        event.preventDefault();
        openDetail(row.getAttribute('data-slug'));
      }
    });

    $$('#board-table thead th[data-sort]').forEach((header) => {
      header.tabIndex = 0;
      header.addEventListener('click', () => sortBy(header.getAttribute('data-sort')));
      header.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          sortBy(header.getAttribute('data-sort'));
        }
      });
    });

    $('#detail').addEventListener('click', (event) => {
      if (event.target.closest('[data-close]')) closeDetail();
    });
  }

  function showDataError() {
    $('#stats').innerHTML = [
      statBlock('Protocols scanned', '—', ''),
      statBlock('Pre-token found', '—', 'accent'),
      statBlock('Watchlist', '—', 'warm'),
      statBlock('Board airdrop pool', '—', 'accent'),
    ].join('');
    $('#board-body').innerHTML =
      '<tr><td colspan="10" class="empty">No board data found. Run <code>main.ts</code> to write <code>data.js</code> next to this page.</td></tr>';
    $('#result-count').textContent = 'data.js not loaded';
    $('#data-source').textContent = 'Data: unavailable';
  }

  function init() {
    board = window.BOARD;
    if (!board) return showDataError();
    const rawRows = Array.isArray(board) ? board : board.rows;
    if (!Array.isArray(rawRows)) return showDataError();
    rows = rawRows.map(normalizeRow).filter(Boolean);
    if (rows.length === 0) return showDataError();
    bySlug = new Map(rows.map((row) => [row.slug, row]));

    readQuery();
    if (state.slug && !bySlug.has(state.slug)) state.slug = '';
    populateControls();
    renderHeader();
    attachEvents();
    renderBoard();
    if (state.slug) openDetail(state.slug, false);
  }

  function start() {
    if (window.BOARD) {
      init();
      return;
    }
    const script = document.createElement('script');
    script.src = './data.js';
    script.onload = () => {
      if (window.BOARD) init();
      else showDataError();
    };
    script.onerror = () => showDataError();
    document.head.appendChild(script);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
