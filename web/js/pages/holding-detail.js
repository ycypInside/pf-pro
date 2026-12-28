import { hasConfig, loadConfig, tryGet } from '../api.js';
import { cacheKey, fetchBundle, partsFromEnvelope, readCache } from '../bundle.js';
import { h, mount } from '../dom.js';
import { formatMoney, formatPct, formatTwd } from '../format.js';
import { renderMarkdown } from '../markdown.js';
import { taipeiMonth } from '../money.js';
import { drawPriceChart } from '../price-chart.js';
import { buildV3Holdings, extractReportSummary, formatShortDate, loadDecidedMap } from '../v3-helpers.js';

export async function renderHoldingDetail(main, ctx) {
  const assetId = (ctx.query && (ctx.query.asset || ctx.query.id)) || '';
  if (!hasConfig()) {
    mount(main, h('p', { class: 'muted' }, '請先完成連線設定。'));
    return;
  }
  const backBar = h('div', { class: 'v3-back-row' },
    h('button', { type: 'button', class: 'text-btn', onClick: () => ctx.go('overview') }, '← 返回今天'));
  mount(main, backBar, h('p', { class: 'muted' }, '讀取標的資料中…'));

  const month = taipeiMonth();
  const names = ['holdings', 'holding_cards', 'alerts'];
  const stored = readCache(cacheKey('bundle', names, month));
  let parts = stored ? partsFromEnvelope(stored.body, names) : null;
  if (!parts) {
    const loaded = await fetchBundle(tryGet, names, {}, { month, token: loadConfig().token });
    if (!ctx.alive()) return;
    parts = loaded.parts;
  }

  const holdings = parts.holdings && parts.holdings.ok ? (parts.holdings.data.holdings || []) : [];
  const cards = parts.holding_cards && parts.holding_cards.ok ? (parts.holding_cards.data.cards || []) : [];
  const alerts = parts.alerts && parts.alerts.ok ? (parts.alerts.data.alerts || []) : [];
  const { rows } = buildV3Holdings(holdings, cards, alerts, loadDecidedMap());
  const row = rows.find((r) => r.assetId === assetId || r.symbol === assetId);

  if (!row) {
    main.replaceChildren(backBar, h('section', { class: 'card' },
      h('h2', {}, '找不到這檔持股'),
      h('p', { class: 'muted' }, '請從「今天」頁面的持股列表點選標的。')));
    return;
  }

  // 1. Conclusion block at top
  const conclusionTone = row.tone === 'red' ? 'v3-badge red' : row.tone === 'amber' ? 'v3-badge amber' : 'v3-badge ok';
  const activeRules = (row.card && row.card.rules || []).filter((r) => r.status === 'active');
  const conclusionCard = h('section', { class: 'card v3-detail-hero' },
    h('div', { class: 'v3-row-top' },
      h('div', {},
        h('span', { class: 'v3-code' }, row.symbol),
        h('h2', { class: 'v3-detail-name' }, row.name)),
      h('span', { class: conclusionTone }, row.statusLabel)),
    row.card && row.card.note ? h('p', { class: 'v3-note' }, row.card.note) : null,
    activeRules.length ? h('ul', { class: 'v3-rule-list' }, activeRules.map((r) => {
      const target = r.level != null && r.level !== '' ? `價位 ${r.level}` : r.pct != null && r.pct !== '' ? `回檔 ${r.pct}%` : r.date ? `檢討日 ${r.date}` : '';
      const days = Number(r.confirm_days) > 1 ? `（連續收盤 ${r.confirm_days} 天）` : '';
      return h('li', {}, `${target}${days}：${r.action || '留意條件'}`);
    })) : h('p', { class: 'muted' }, '目前無啟用中的價位出場條件。'));

  // 2. Key numbers (qty / avg cost / latest price / P&L — separate fields; missing cost shown as 未填寫)
  const costText = row.costKnown && row.avgCost != null ? formatMoney(row.avgCost, row.currency) : '未填寫';
  const priceText = row.lastPrice != null ? `${formatMoney(row.lastPrice, row.currency)}（${formatShortDate(row.priceDate)}）` : '—';
  const pnlText = row.costKnown && row.pnlTwd != null
    ? `${formatTwd(row.pnlTwd)}${row.pnlPct != null ? `（${formatPct(row.pnlPct)}）` : ''}`
    : '無法計算（成本未填寫）';

  const numbersCard = h('section', { class: 'card' },
    h('h3', { class: 'v3-sec-title' }, '持倉與損益'),
    h('div', { class: 'v3-kv-grid' },
      kv('股數／單位', row.quantity.toLocaleString('zh-Hant', { maximumFractionDigits: 3 })),
      kv('平均成本', costText),
      kv('最新價格', priceText),
      kv('帳面損益', pnlText),
      kv('市值（台幣）', formatTwd(row.marketValueTwd))));

  // 3. Chart container (isolated error boundary: if chart fails, all other sections still render!)
  const chartCard = h('section', { class: 'card' },
    h('h3', { class: 'v3-sec-title' }, '價格走勢與均線／出場條件'),
    h('p', { class: 'muted' }, '載入走勢圖中…'));

  // 4. 3-bullet summary + collapsed full report
  const reportCard = h('section', { class: 'card' },
    h('h3', { class: 'v3-sec-title' }, '研究摘要與完整報告'),
    h('p', { class: 'muted' }, '讀取研究報告中…'));

  main.replaceChildren(backBar, conclusionCard, numbersCard, chartCard, reportCard);

  // Load chart and research report in parallel; neither failure blocks the other
  const [chartR, reportR] = await Promise.all([
    tryGet('chart', { asset: row.assetId }).catch((e) => ({ ok: false, error: e })),
    tryGet('stock_report', { symbol: row.symbol }).catch((e) => ({ ok: false, error: e })),
  ]);
  if (!ctx.alive()) return;

  // Render chart or clean fallback
  chartCard.replaceChildren(h('h3', { class: 'v3-sec-title' }, '價格走勢與均線／出場條件'));
  try {
    if (chartR && chartR.ok && chartR.data && Array.isArray(chartR.data.rows) && chartR.data.rows.length > 1) {
      const canvas = h('canvas', { class: 'v3-chart-canvas', width: '360', height: '200' });
      chartCard.append(canvas, h('p', { class: 'hint' }, '含收盤價、20日線、60日線與有效出場線（若有）。'));
      drawPriceChart(canvas, chartR.data);
    } else {
      chartCard.append(h('p', { class: 'muted' }, '此標的暫無走勢圖資料（不影響上方持倉與條件顯示）。'));
    }
  } catch {
    chartCard.append(h('p', { class: 'muted' }, '走勢圖載入失敗，請稍後重試（其餘持倉與報告資訊皆正常顯示）。'));
  }

  // Render 3-bullet summary + collapsed full report
  reportCard.replaceChildren(h('h3', { class: 'v3-sec-title' }, '研究摘要與完整報告'));
  const md = reportR && reportR.ok && reportR.data && (reportR.data.md || reportR.data.markdown || '');
  if (md) {
    const bullets = extractReportSummary(md);
    if (bullets.length) {
      reportCard.append(h('ul', { class: 'v3-bullets' }, bullets.map((b) => h('li', {}, b))));
    }
    const details = h('details', { class: 'v3-details' },
      h('summary', {}, `展開完整報告${reportR.data.report_date ? `（${reportR.data.report_date}）` : ''}`),
      h('div', { class: 'v3-md-body' }));
    const bodyEl = details.querySelector('.v3-md-body');
    renderMarkdown(bodyEl, md);
    reportCard.append(details);
  } else {
    reportCard.append(h('p', { class: 'muted' }, '目前沒有這檔標的的完整研究報告。'));
  }
}

function kv(label, value) {
  return h('div', { class: 'v3-kv' },
    h('span', { class: 'v3-kv-label' }, label),
    h('strong', { class: 'v3-kv-val' }, value));
}
