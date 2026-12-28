import { hasConfig, loadConfig, tryGet } from '../api.js';
import { cacheKey, fetchOverview, freshnessNote, readCache, staleView, viewFromOverview } from '../bundle.js';
import { h, mount } from '../dom.js';
import { formatMoney, formatPct, formatTwd } from '../format.js';
import { explainError, netWorth, taipeiMonth } from '../money.js';
import { dayChange } from '../p1.js';
import {
  buildV3Holdings,
  computeInvestmentProfit,
  formatShortDate,
  loadDecidedMap,
  markDecidedLocal,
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

  if (latestView) paint();
  else main.append(h('p', { class: 'muted' }, '讀取中…'));

  const [loaded, cardsR, dcaR] = await Promise.all([
    fetchOverview(month, tryGet, { token }),
    tryGet('holding_cards'),
    tryGet('dca'),
  ]);
  if (!ctx.alive()) return;
  latestView = loaded;
  latestMeta = null;
  latestCards = cardsR.ok ? (cardsR.data.cards || []) : [];
  latestDca = dcaR.ok ? (dcaR.data.items || []) : [];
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
    const decItems = (decData.items || []).filter((it) => it.kind === 'exit_line' || it.kind === 'dca_paused');

    const { rows, watchItems, soldItems } = buildV3Holdings(holdings, latestCards, alerts, decidedMap);
    const pendingDec = decItems.filter((it) => !decidedMap[it.ref]);
    const doneDec = decItems.filter((it) => !!decidedMap[it.ref]);

    // Collect future scheduled review dates (e.g. 1/5 quarterly review, 1/8 MU confirmation)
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

    // === BLOCK 1: 1. 今天需要你決定的事 ===
    const block1 = h('section', { class: 'card v3-block' },
      h('div', { class: 'v3-block-head' },
        h('h2', { class: 'v3-sec-title' }, '1. 今天需要你決定的事'),
        h('span', { class: pendingDec.length ? 'v3-pill red' : 'v3-pill ok' },
          pendingDec.length ? `${pendingDec.length} 件待決定` : '今天無需動手')),
      pendingDec.length
        ? h('div', { class: 'v3-dec-list' }, pendingDec.map((it) => decisionRow(it, false)))
        : h('p', { class: 'v3-calm' }, '目前沒有尚未處理的觸發條件，照原計畫持有即可。'),
      watchItems.length ? h('div', { class: 'v3-watch-box' },
        h('p', { class: 'v3-subhead' }, '觀察名單（未持有）'),
        ...watchItems.map((w) => h('div', { class: 'v3-watch-row' },
          h('strong', {}, `${w.key} ${w.name}`),
          h('span', { class: 'muted' }, w.note)))) : null,
      (futureReviews.length || doneDec.length) ? h('details', { class: 'v3-details' },
        h('summary', {}, `尚未到期檢討（${futureReviews.length}）與已處理項目（${doneDec.length}）`),
        futureReviews.length ? h('ul', { class: 'v3-mini-list' }, futureReviews.slice(0, 6).map((f) =>
          h('li', {}, `${formatShortDate(f.date)} · ${f.name}：${f.action}`))) : null,
        doneDec.length ? h('div', { class: 'v3-dec-list' }, doneDec.map((it) => decisionRow(it, true))) : null) : null);

    // === BLOCK 2: 2. 淨資產與上週變化 ===
    const balances = balancesR && balancesR.ok ? (balancesR.data.balances || []) : [];
    const nwObj = (balancesR && balancesR.ok && balancesR.data.net_worth) || netWorth(balances);
    const nwTwd = nwObj.net_worth_twd;
    const chg = dayChange(decData.nw_day_change);
    const profit = computeInvestmentProfit(holdings);
    const latestPriceDate = rows.reduce((best, r) => (r.priceDate && r.priceDate > best ? r.priceDate : best), '');

    const deltaText = chg && chg.change_twd != null
      ? `${chg.change_twd >= 0 ? '+' : ''}${formatTwd(chg.change_twd)}${chg.change_pct != null ? `（${formatPct(chg.change_pct)}）` : ''}`
      : '尚無前期快照';
    const deltaClass = chg && chg.change_twd != null ? (chg.change_twd >= 0 ? 'v3-up' : 'v3-down') : 'muted';

    const block2 = h('section', { class: 'card v3-block v3-nw-card' },
      h('div', { class: 'v3-block-head' },
        h('h2', { class: 'v3-sec-title' }, '2. 淨資產與上週變化'),
        latestPriceDate ? h('span', { class: 'v3-date-tag' }, `報價至 ${formatShortDate(latestPriceDate)}`) : null),
      h('div', { class: 'v3-nw-main' },
        h('p', { class: 'v3-nw-num' }, nwTwd != null ? formatTwd(nwTwd) : '—'),
        h('p', { class: `v3-nw-delta ${deltaClass}` }, `較前期：${deltaText}`)),
      h('div', { class: 'v3-nw-sub' },
        h('div', {},
          h('span', { class: 'v3-kv-label' }, '投資帳面損益（不含未填成本標的）'),
          h('strong', { class: profit.pnlTwd >= 0 ? 'v3-up' : 'v3-down' },
            `${profit.pnlTwd >= 0 ? '+' : ''}${formatTwd(profit.pnlTwd)}${profit.pct != null ? `（${formatPct(profit.pct)}）` : ''}`)),
        profit.excluded.length
          ? h('p', { class: 'hint' }, `已排除成本未填寫標的：${profit.excluded.join('、')}（淨資產不含保險）。`)
          : h('p', { class: 'hint' }, '淨資產不含保險保單。')));

    // === BLOCK 3: 3. 持股（最接近出場條件排前面） ===
    const pendingDcaNotes = latestDca.filter((d) => String(d.note || '').includes('在途') || String(d.note || '').includes('待確認'));
    const block3 = h('section', { class: 'card v3-block' },
      h('div', { class: 'v3-block-head' },
        h('h2', { class: 'v3-sec-title' }, '3. 持股（最接近出場條件排前面）'),
        h('span', { class: 'muted' }, `${rows.length} 檔`)),
      rows.length
        ? h('div', { class: 'v3-hold-list' }, rows.map((row) => holdingRow(row)))
        : h('p', { class: 'muted' }, '目前沒有持有中的標的。'),
      (pendingDcaNotes.length || soldItems.length) ? h('details', { class: 'v3-details' },
        h('summary', {}, `在途定額（${pendingDcaNotes.length}）與已出清歷史（${soldItems.length}）`),
        pendingDcaNotes.length ? h('div', { class: 'v3-sub-group' },
          h('p', { class: 'v3-subhead' }, '在途／待確認定額'),
          h('ul', { class: 'v3-mini-list' }, pendingDcaNotes.map((d) => h('li', {}, `${d.name}：${d.note}`)))) : null,
        soldItems.length ? h('div', { class: 'v3-sub-group' },
          h('p', { class: 'v3-subhead' }, '已出清標的（歷史）'),
          h('ul', { class: 'v3-mini-list' }, soldItems.map((s) => h('li', {}, `${s.key} ${s.name}：${s.note}`)))) : null) : null);

    mount(main, freshnessNote(latestMeta), block1, block2, block3);
  }

  function decisionRow(item, isDone) {
    const toneCls = isDone ? 'ok' : (item.level === 'red' ? 'red' : 'amber');
    const summary = h('summary', { class: 'v3-dec-summary' },
      h('span', { class: `v3-dot ${toneCls}`, 'aria-hidden': 'true' }),
      h('span', { class: 'v3-dec-title' }, item.title),
      h('span', { class: 'v3-chev', 'aria-hidden': 'true' }, '›'));
    const assetMatch = String(item.ref || '').split(':')[0];
    return h('details', { class: 'v3-dec-item' },
      summary,
      h('div', { class: 'v3-dec-body' },
        h('p', {}, item.detail || '請檢視最新價格與出場條件。'),
        h('div', { class: 'v3-dec-actions' },
          !isDone
            ? h('button', {
              type: 'button',
              class: 'btn primary v3-btn-sm',
              onClick: () => { markDecidedLocal(item.ref, '已檢視處理'); paint(); },
            }, '標記已處理')
            : h('button', {
              type: 'button',
              class: 'btn v3-btn-sm',
              onClick: () => { unmarkDecidedLocal(item.ref); paint(); },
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
