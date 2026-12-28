import assert from 'node:assert/strict';
import test from 'node:test';
import { buildV3Holdings, computeInvestmentProfit, displaySymbol, extractReportSummary, hasKnownCost } from './v3-helpers.js';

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
