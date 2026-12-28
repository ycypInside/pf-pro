import { hasConfig, loadConfig, tryGet } from '../api.js';
import { cacheKey, fetchOverview, freshnessNote, readCache, staleView, viewFromOverview } from '../bundle.js';
import { h, mount } from '../dom.js';
import { formatMoney, formatPct, formatTwd } from '../format.js';
import { explainError, netWorth, taipeiMonth } from '../money.js';
import {
  buildV3Holdings,
  classifyV3Decisions,
  computeInvestmentProfit,
  computeLoanBalanceTwd,
  computeWeeklyChange,
  formatShortDate,
  formatWan,
  loadDecidedMap,
  markDecidedLocal,
  summarizePriceDates,
  unmarkDecidedLocal,
} from '../v3-helpers.js';

export async function renderDashboard(main, ctx) {
  if (!hasConfig()) {
    main.append(needConfig(ctx));
    return;
  }
  const month = taipeiMonth();
  const token = loadConfig().token;
  const stored = readCache(cacheKey('overview', [], month));
  let latestView = stored ? viewFromOverview(stored.body) : null;
  let latestMeta = stored ? staleView(stored.savedAt) : null;
  let latestCards = [];
  let latestDca = [];
  let latestPerfSeries = [];
  let holdingFilter = 'all';

  if (latestView) paint();
  else main.append(h('p', { class: 'muted' }, '讀取中…'));

  const [loaded, cardsR, dcaR, perfR] = await Promise.all([
    fetchOverview(month, tryGet, { token }),
    tryGet('holding_cards'),
    tryGet('dca'),
    tryGet('performance', { period: '1M' }).catch(() => ({ ok: false })),
  ]);
  if (!ctx.alive()) return;
  latestView = loaded;
  latestMeta = null;
  latestCards = cardsR.ok ? (cardsR.data.cards || []) : [];
  latestDca = dcaR.ok ? (dcaR.data.items || []) : [];
  latestPerfSeries = perfR && perfR.ok ? (perfR.data.series || []) : [];
  paint();

  function paint() {
    const { accountsR, balancesR, holdingsR, alertsR, decisionsR } = latestView;
    main.replaceChildren();
    const fatal = [accountsR, balancesR].find((item) => !item.ok);
    if (fatal && fatal.error && fatal.error.payload && fatal.error.payload.error === 'unauthorized') {
      main.append(
        h('div', { class: 'banner err', role: 'alert' },
          h('strong', {}, '連線密碼無效'),
          h('p', {}, explainError('unauthorized'))),
        h('button', { type: 'button', class: 'btn primary', onClick: () => ctx.go('settings') }, '前往設定'));
      return;
    }

    const decidedMap = loadDecidedMap();
    const holdings = holdingsR && holdingsR.ok ? (holdingsR.data.holdings || []) : [];
    const alerts = alertsR && alertsR.ok ? (alertsR.data.alerts || []) : [];
    const decData = decisionsR && decisionsR.ok ? decisionsR.data : {};

    const { rows, watchItems, soldItems } = buildV3Holdings(holdings, latestCards, alerts, decidedMap);
    const { urgent, ongoing, decided } = classifyV3Decisions(decData.items || [], decidedMap);

    // Collect future scheduled review dates (e.g. quarterly reviews, scheduled check-ins)
    const todayIso = new Date().toISOString().slice(0, 10);
    const futureReviews = [];
    const seenFuture = new Set();
    for (const c of latestCards) {
      if (c.status && c.status !== 'active') continue;
      for (const r of c.rules || []) {
        if (r.status === 'active' && r.type === 'date_reached' && r.date && r.date > todayIso) {
          const key = `${r.date}|${r.action}`;
          if (seenFuture.has(key)) continue;
          seenFuture.add(key);
          futureReviews.push({ date: r.date, name: c.name, action: r.action || '排定檢討' });
        }
      }
    }
    futureReviews.sort((a, b) => a.date.localeCompare(b.date));

    // === BLOCK 1: 1. 今天需要你決定的事 (compact 1-line rows so Net Worth stays on first 393x852 screen!) ===
    const collapsedCount = futureReviews.length + ongoing.length + decided.length;
    const block1 = h('section', { class: 'v3-section' },
      h('h2', { class: 'v3-section-h' }, '1. 今天需要你決定的事'),
      h('div', { class: 'v3-dec-list' },
        urgent.length
          ? urgent.map((it) => decisionRow(it, false))
          : [h('div', { class: 'v3-calm-row' },
            h('span', { class: 'v3-check-badge', 'aria-hidden': 'true' }, '✓'),
            h('span', {}, '今天無需動手，照原計畫持有即可。'))],
        ...watchItems.map((w) => h('details', { class: 'v3-dec-item v3-watch-item' },
          h('summary', { class: 'v3-dec-summary' },
            h('span', { class: 'v3-tag-watch' }, '觀察'),
            h('span', { class: 'v3-dec-title' }, `${w.name} ${w.key} ｜ ${w.note}`),
            h('span', { class: 'v3-chev', 'aria-hidden': 'true' }, '▾')),
          h('div', { class: 'v3-dec-body' },
            h('p', {}, w.note || '未持有，持續觀察再進場條件。'))))),
      collapsedCount ? h('details', { class: 'v3-later-bar' },
        h('summary', { class: 'v3-later-summary' },
          h('span', {}, `尚未到期的檢討（${futureReviews.length}）、持續追蹤提醒（${ongoing.length}）與已處理（${decided.length}）`),
          h('span', { class: 'v3-later-cta' }, '展開')),
        h('div', { class: 'v3-later-body' },
          futureReviews.length ? h('div', { class: 'v3-sub-group' },
            h('p', { class: 'v3-subhead' }, '尚未到期的檢討排程'),
            h('ul', { class: 'v3-mini-list' }, futureReviews.slice(0, 8).map((f) =>
              h('li', {}, `${formatShortDate(f.date)} · ${f.name}：${f.action}`)))) : null,
          ongoing.length ? h('div', { class: 'v3-sub-group' },
            h('p', { class: 'v3-subhead' }, `持續追蹤中的既有提醒（${ongoing.length}）`),
            h('div', { class: 'v3-dec-list' }, ongoing.map((it) => decisionRow(it, false)))) : null,
          decided.length ? h('div', { class: 'v3-sub-group' },
            h('p', { class: 'v3-subhead' }, `已標記處理紀錄（${decided.length}）`),
            h('div', { class: 'v3-dec-list' }, decided.map((it) => decisionRow(it, true)))) : null)) : null);

    // === BLOCK 2: 2. 淨資產與上週變化 (aligned with approved v3 preview, 100% real data) ===
    const balances = balancesR && balancesR.ok ? (balancesR.data.balances || []) : [];
    const nwObj = (balancesR && balancesR.ok && balancesR.data.net_worth) || netWorth(balances);
    const nwTwd = nwObj.net_worth_twd;
    const totalAssetsTwd = nwObj.total_assets_twd;
    const loanTwd = computeLoanBalanceTwd(balances, nwObj);
    const profit = computeInvestmentProfit(holdings);
    const wk = computeWeeklyChange(nwTwd, latestPerfSeries, decData.nw_day_change);
    const priceSummary = summarizePriceDates(rows);

    const deltaPillCls = wk ? (wk.diffTwd >= 0 ? 'v3-delta-pill up' : 'v3-delta-pill down') : 'v3-delta-pill neutral';
    const deltaText = wk
      ? `${wk.diffTwd >= 0 ? '▲ +' : '▼ '}${formatTwd(wk.diffTwd)}${wk.diffPct != null ? `（${formatPct(wk.diffPct)}）` : ''}`
      : '尚無前期快照';
    const exclNote = profit.excluded.length ? `（不含${profit.excluded.join('、')}）` : '';

    const block2 = h('section', { class: 'v3-section' },
      h('h2', { class: 'v3-section-h' }, '2. 淨資產與上週變化'),
      h('div', { class: 'card v3-nw-card' },
        h('div', { class: 'v3-nw-top' },
          h('span', {}, '淨資產（不含保險）'),
          h('span', {}, profit.pct != null ? `投資報酬 ${formatPct(profit.pct)}${exclNote}` : '')),
        h('p', { class: 'v3-nw-num' }, nwTwd != null ? formatTwd(nwTwd) : '—'),
        h('div', { class: 'v3-nw-delta-row' },
          h('span', { class: deltaPillCls }, deltaText),
          wk ? h('span', { class: 'v3-nw-ref' }, wk.label) : h('span', { class: 'v3-nw-ref' }, '較前期：尚無前期快照')),
        h('div', { class: 'v3-nw-grid' },
          h('div', { class: 'v3-nw-cell' },
            h('span', {}, '總資產'),
            h('strong', {}, formatWan(totalAssetsTwd))),
          h('div', { class: 'v3-nw-cell' },
            h('span', {}, '貸款餘額'),
            h('strong', {}, formatWan(loanTwd))),
          h('div', { class: 'v3-nw-cell' },
            h('span', {}, profit.excluded.length ? '投資損益（不含未填）' : '投資損益'),
            h('strong', { class: profit.pnlTwd >= 0 ? 'v3-up' : 'v3-down' },
              `${profit.pnlTwd >= 0 ? '+' : ''}${formatWan(profit.pnlTwd)}`))),
        priceSummary ? h('p', { class: 'v3-nw-time' }, priceSummary) : null));

    // === BLOCK 3: 3. 持股（最接近出場條件排前面） ===
    const filteredRows = rows.filter((r) => {
      if (holdingFilter === 'near') return r.tier <= 2;
      if (holdingFilter === 'tw') return r.assetId.startsWith('TW-');
      if (holdingFilter === 'us') return r.assetId.startsWith('US-');
      if (holdingFilter === 'fund') return r.assetId.startsWith('FUND-');
      return true;
    });
    const filterDefs = [
      { id: 'all', label: `全部 (${rows.length})` },
      { id: 'near', label: '有出場價／近線' },
      { id: 'tw', label: '台股' },
      { id: 'us', label: '美股' },
      { id: 'fund', label: '基金' },
    ];
    const pendingDcaNotes = latestDca.filter((d) => String(d.note || '').includes('在途') || String(d.note || '').includes('待確認'));

    const block3 = h('section', { class: 'v3-section' },
      h('div', { class: 'v3-block-head' },
        h('h2', { class: 'v3-section-h' }, '3. 持股（最接近出場條件排前面）'),
        h('span', { class: 'muted', style: 'font-size:0.76rem' }, '點看走勢')),
      h('div', { class: 'v3-filter-row', role: 'group', 'aria-label': '篩選持股' },
        filterDefs.map((f) => h('button', {
          type: 'button',
          class: holdingFilter === f.id ? 'v3-chip on' : 'v3-chip',
          onClick: () => { holdingFilter = f.id; paint(); },
        }, f.label))),
      filteredRows.length
        ? h('div', { class: 'v3-hold-list' }, filteredRows.map((row) => holdingRow(row)))
        : h('p', { class: 'muted' }, '此分類目前沒有持有中的標的。'),
      (pendingDcaNotes.length || soldItems.length) ? h('details', { class: 'v3-later-bar' },
        h('summary', { class: 'v3-later-summary' },
          h('span', {}, `在途定額（${pendingDcaNotes.length}）與已出清歷史（${soldItems.length}）`),
          h('span', { class: 'v3-later-cta' }, '展開')),
        h('div', { class: 'v3-later-body' },
          pendingDcaNotes.length ? h('div', { class: 'v3-sub-group' },
            h('p', { class: 'v3-subhead' }, '在途／待確認定額'),
            h('ul', { class: 'v3-mini-list' }, pendingDcaNotes.map((d) => h('li', {}, `${d.name}：${d.note}`)))) : null,
          soldItems.length ? h('div', { class: 'v3-sub-group' },
            h('p', { class: 'v3-subhead' }, '已出清標的（歷史）'),
            h('ul', { class: 'v3-mini-list' }, soldItems.map((s) => h('li', {}, `${s.key} ${s.name}：${s.note}`)))) : null)) : null);

    mount(main, freshnessNote(latestMeta), block1, block2, block3);
  }

  function decisionRow(item, isDone) {
    const tagCls = isDone ? 'v3-tag-ok' : (item.level === 'red' ? 'v3-tag-urgent' : 'v3-tag-amber');
    const tagText = isDone ? '已處理' : (item.badge || (item.level === 'red' ? '留意' : '提醒'));
    const ref = String(item.ref || item.title || '');
    const assetMatch = ref.includes(':') ? ref.split(':')[0] : '';
    return h('details', { class: 'v3-dec-item' },
      h('summary', { class: 'v3-dec-summary' },
        h('span', { class: tagCls }, tagText),
        h('span', { class: 'v3-dec-title' }, item.title),
        h('span', { class: 'v3-chev', 'aria-hidden': 'true' }, '▾')),
      h('div', { class: 'v3-dec-body' },
        h('p', {}, item.detail || '請檢視最新價格與出場條件。'),
        h('div', { class: 'v3-dec-actions' },
          !isDone
            ? h('button', {
              type: 'button',
              class: 'btn primary v3-btn-sm',
              onClick: () => { markDecidedLocal(ref, '已檢視處理'); paint(); },
            }, '標記已處理')
            : h('button', {
              type: 'button',
              class: 'btn v3-btn-sm',
              onClick: () => { unmarkDecidedLocal(ref); paint(); },
            }, '移回待決定'),
          assetMatch ? h('button', {
            type: 'button',
            class: 'btn v3-btn-sm',
            onClick: () => ctx.go('holding', { asset: assetMatch }),
          }, '查看標的') : null)));
  }

  function holdingRow(row) {
    const pnlStr = row.costKnown && row.pnlTwd != null
      ? `${row.pnlTwd >= 0 ? '+' : ''}${formatTwd(row.pnlTwd)}${row.pnlPct != null ? ` (${formatPct(row.pnlPct)})` : ''}`
      : '成本未填';
    const pnlCls = !row.costKnown || row.pnlTwd == null ? 'muted' : (row.pnlTwd >= 0 ? 'v3-up' : 'v3-down');
    const pillCls = row.tone === 'red' ? 'v3-pill red' : row.tone === 'amber' ? 'v3-pill amber' : row.tone === 'decided' ? 'v3-pill muted' : 'v3-pill ok';
    return h('button', {
      type: 'button',
      class: 'v3-hold-row',
      onClick: () => ctx.go('holding', { asset: row.assetId }),
    },
    h('div', { class: 'v3-hold-left' },
      h('div', { class: 'v3-hold-name-line' },
        h('span', { class: 'v3-code' }, row.symbol),
        h('strong', { class: 'v3-hold-name' }, row.name)),
      h('span', { class: pillCls }, row.statusLabel)),
    h('div', { class: 'v3-hold-right' },
      h('strong', { class: 'v3-price' }, row.lastPrice != null ? formatMoney(row.lastPrice, row.currency) : '—'),
      h('span', { class: `v3-pnl ${pnlCls}` }, pnlStr)));
  }
}

function needConfig(ctx) {
  return h('section', { class: 'card stack' },
    h('h2', {}, '開始使用 PF PRO'),
    h('p', { class: 'lede' }, '請先設定你的資料來源網址與連線密碼。設定只會儲存在這台裝置的瀏覽器。'),
    h('button', { type: 'button', class: 'btn primary', onClick: () => ctx.go('settings') }, '前往設定'));
}
