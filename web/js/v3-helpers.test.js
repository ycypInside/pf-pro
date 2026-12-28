import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildV3Holdings,
  classifyV3Decisions,
  computeInvestmentProfit,
  computeLoanBalanceTwd,
  computeWeeklyChange,
  displaySymbol,
  extractReportSummary,
  hasKnownCost,
  parseDecisionState,
  summarizePriceDates,
} from './v3-helpers.js';

test('displaySymbol preserves leading zeros for TW-00xxx ETFs', () => {
  assert.equal(displaySymbol('TW-0050', 50), '0050');
  assert.equal(displaySymbol('TW-006208', 6208), '006208');
  assert.equal(displaySymbol('TW-00881', 881), '00881');
  assert.equal(displaySymbol('TW-00981A', '00981A'), '00981A');
  assert.equal(displaySymbol('US-MU', 'MU'), 'MU');
});

test('hasKnownCost & computeInvestmentProfit exclude missing/zero cost holdings', () => {
  assert.equal(hasKnownCost({ avg_cost: 0, cost_basis_twd: 0 }), false);
  assert.equal(hasKnownCost({ avg_cost: null }), false);
  assert.equal(hasKnownCost({ avg_cost: 65.02 }), true);
  const res = computeInvestmentProfit([
    { name: '鴻海', quantity: 1000, avg_cost: 0, cost_basis_twd: 0, market_value_twd: 223000, unrealized_pnl_twd: 223000 },
    { name: '富邦台50', quantity: 100, avg_cost: 100, cost_basis_twd: 10000, market_value_twd: 15000, unrealized_pnl_twd: 5000 },
  ]);
  assert.equal(res.pnlTwd, 5000);
  assert.equal(res.costTwd, 10000);
  assert.deepEqual(res.excluded, ['鴻海']);
});

test('classifyV3Decisions uses backend covered_rules, due reviews, and new triggers (no day-count heuristic)', () => {
  const ds = parseDecisionState({
    v3_decision_state: JSON.stringify({
      pending: [{ id: 'p1', code: '2317', holding: '鴻海', shortTitle: '鴻海｜長期持有', deadline: '12/31 前', actions: ['改列長期持有'] }],
      watch: [{ id: 'w1', shortTitle: '長榮航 2618｜觀察' }],
      later: [
        { date: '2027-01-05', label: '1/5 到期', title: '季檢', detail: '未來' },
        { date: '2026-12-28', label: '12/28 到期', title: '今日到期檢討', detail: '到期' },
      ],
      decided: [{ date: '2026-12-23', holding: 'MU', decision: '續抱' }],
      covered_rules: { '2317:all': { date: '2026-12-22' }, 'AAL:fail': { date: '2026-12-11' } },
    }),
  });
  const liveItems = [
    { kind: 'exit_line', level: 'red', ref: '2317:all', title: '鴻海：全部了結', detail: '收盤 223 / 線 226.5，連續 4/1 日' },
    { kind: 'exit_line', level: 'amber', ref: 'AAL:fail', title: '美國航空', detail: '收盤 12.32 / 線 12.55，連續 8/3 日' },
    { kind: 'exit_line', level: 'red', ref: 'TSLA:fail', title: '特斯拉：新觸發', detail: '收盤 330 / 線 345，連續 1/1 日' },
    { kind: 'exit_line', level: 'red', ref: '00881:dd20', title: '00881 回檔', detail: '自高點 57 回檔 -35%（門檻 20%）' },
    { kind: 'dca_paused', level: 'amber', ref: 'dca-1', title: '現金煞車', detail: '淨現金低於 2%' },
  ];
  const res = classifyV3Decisions(liveItems, ds, {}, '2026-12-28');
  assert.deepEqual(res.pending.map((p) => p.id), ['p1', 'review-2026-12-28-今日到期檢討', 'TSLA:fail']);
  assert.equal(res.later.length, 1);
  assert.equal(res.coveredLive.length, 2);
  assert.equal(res.ongoing.length, 2); // drawdown + cash brake kept in ongoing, NOT marked decided
  assert.equal(res.decided.length, 1);
});

test('computeWeeklyChange uses real 7-day performance point when available and falls back accurately', () => {
  const series = [
    { date: '2026-12-21', nav: 13000000 },
    { date: '2026-12-27', nav: 12800000 },
    { date: '2026-12-28', nav: 12900000 },
  ];
  const wk = computeWeeklyChange(12900000, series, null);
  assert.equal(wk.isWeekly, true);
  assert.equal(wk.diffTwd, -100000);
  assert.equal(wk.label, '較上週 12/21 收盤');

  const fb = computeWeeklyChange(12900000, [], { change_twd: -12000, change_pct: -0.001, prev_date: '2026-12-25' });
  assert.equal(fb.isWeekly, false);
  assert.equal(fb.label, '較 12/25 快照');
});

test('computeLoanBalanceTwd & summarizePriceDates compute from live rows', () => {
  assert.equal(computeLoanBalanceTwd([{ type: 'loan', balance_twd: -1146038 }], {}), 1146038);
  const summary = summarizePriceDates([
    { assetId: 'TW-0050', priceDate: '2026-12-28' },
    { assetId: 'US-MU', priceDate: '2026-12-24' },
    { assetId: 'FUND-ACIC01', priceDate: '2026-12-24' },
    { assetId: 'FUND-JFZF3', priceDate: '2026-12-23' },
  ]);
  assert.equal(summary, '台股 12/28 收盤 · 美股 12/24 收盤 · 基金 12/23–12/24 淨值');
});

test('buildV3Holdings sorts by 4 tiers and separates watch/sold items', () => {
  const holdings = [
    { asset_id: 'TW-0050', symbol: 50, name: '元大台灣50', quantity: 100, avg_cost: 100, last_price: 200, market_value_twd: 20000, unrealized_pnl_twd: 10000 },
    { asset_id: 'TW-2317', symbol: '2317', name: '鴻海', quantity: 1000, avg_cost: 0, last_price: 223, market_value_twd: 223000 },
    { asset_id: 'TW-2880', symbol: '2880', name: '華南金', quantity: 1000, avg_cost: 25, last_price: 41, market_value_twd: 41000, unrealized_pnl_twd: 16000 },
  ];
  const cards = [
    { card_key: '2317', name: '鴻海', status: 'active', asset_ids: ['TW-2317'], rules: [{ rule_key: '2317:all', type: 'close_below', level: 226.5, status: 'active' }] },
    { card_key: '2880', name: '華南金', status: 'active', asset_ids: ['TW-2880'], rules: [{ rule_key: '2880:ma200', type: 'close_below', level: 39.84, status: 'active' }] },
    { card_key: '2618', name: '長榮航', status: 'watch_reentry', asset_ids: ['TW-2618'], note: '15:32 觀察', rules: [] },
    { card_key: '1218', name: '泰山', status: 'exited', asset_ids: ['TW-1218'], note: '已出清', rules: [] },
  ];
  const alerts = [
    { rule_key: '2317:all', asset_id: 'TW-2317', level: 'red', detail: '跌破 226.5' },
  ];
  const { rows, watchItems, soldItems } = buildV3Holdings(holdings, cards, alerts, {});
  assert.deepEqual(rows.map((r) => r.symbol), ['2317', '2880', '0050']);
  assert.equal(watchItems.length, 1);
  assert.equal(soldItems.length, 1);
});

test('extractReportSummary picks up to 3 bullets', () => {
  const bullets = extractReportSummary('# 標題\n- 第一點結論摘要\n- 第二點風險提示\n- 第三點觀察指標\n- 第四點略過');
  assert.equal(bullets.length, 3);
});
