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

test('displaySymbol preserves leading zeros for TW-00xxx ETFs even without assetId or with .TW suffix', () => {
  assert.equal(displaySymbol('TW-0050', 50), '0050');
  assert.equal(displaySymbol('TW-006208', 6208), '006208');
  assert.equal(displaySymbol('', 6208), '006208');
  assert.equal(displaySymbol('', '6208.TW'), '006208');
  assert.equal(displaySymbol('', 50), '0050');
  assert.equal(displaySymbol('TW-00881', 881), '00881');
  assert.equal(displaySymbol('', 881), '00881');
  assert.equal(displaySymbol('TW-00981A', '00981A'), '00981A');
  assert.equal(displaySymbol('TW-2317', 2317), '2317');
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

test('classifyV3Decisions uses backend triggered_at for price lines, holidays, MAs, drawdowns, and local decidedMap', () => {
  const ds = parseDecisionState({
    v3_decision_state: JSON.stringify({
      pending: [{ id: 'p1', code: '2317', holding: '鴻海', shortTitle: '鴻海｜長期持有', deadline: '12/31 前', sentence: '原本待決', actions: ['改列長期持有'] }],
      manual_alerts: [{ id: 'aal-brent', code: 'AAL', holding: '美國航空', shortTitle: '美國航空｜Brent 105–110 檢討', sentence: '油價觸及 105–110 區間' }],
      watch: [{ id: 'w1', shortTitle: '長榮航 2618｜觀察' }],
      later: [
        { date: '2027-01-05', label: '1/5 到期', title: '季檢', detail: '未來' },
        { date: '2026-12-28', label: '12/28 到期', title: '今日到期檢討', detail: '到期' },
      ],
      decided: [{ date: '2026-12-23', holding: 'MU', decision: '續抱' }],
      covered_rules: {
        // Holiday case: 2317:all decided 12/22, 12/25 was holiday so only 4 trading days to 12/28; triggered_at=12/22 <= 12/22 -> stays covered!
        '2317:all': { date: '2026-12-22' },
        // AAL original decision 12/11 with 12/17 episode acknowledged -> stays covered on 12/17, re-triggers on 12/30!
        'AAL:fail': { date: '2026-12-11', covered_triggered_at: '2026-12-17' },
        // MA200 cleared and re-triggered after 12/23 decision -> MUST re-trigger!
        '2880:ma200': { date: '2026-12-23' },
        // Drawdown (no streak text!) persisting since 12/17 -> stays covered
        '2880:dd25': { date: '2026-12-23' },
        // Drawdown (no streak text!) cleared and re-triggered on 12/29 after 12/17 decision -> MUST re-trigger!
        '2891:dd25': { date: '2026-12-17' },
      },
    }),
  });
  // Local UI decidedMap: TSLA:fail was marked decided on 12/22, then cleared and re-triggered on 12/28 -> MUST re-trigger!
  // MU:fail was marked decided on 12/23, triggered_at is still 10/30 -> stays covered!
  const localDecided = {
    'TSLA:fail': { id: 'TSLA:fail', date: '2026-12-22', holding: '特斯拉', decision: '已處理' },
    'MU:fail': { id: 'MU:fail', date: '2026-12-23', holding: '美光', decision: '已處理' },
  };
  const liveItems = [
    { kind: 'exit_line', type: 'close_below', level: 'red', ref: '2317:all', title: '鴻海：全部了結', detail: '收盤 223 / 線 226.5，連續 4/1 日', triggered_at: '2026-12-22', close_date: '2026-12-28', streak_days: 4 },
    { kind: 'exit_line', type: 'close_below', level: 'amber', ref: '2317:ma60', title: '鴻海：跌破季線', detail: '收盤 223 / 季線 225，連續 1/1 日', triggered_at: '2026-12-28', close_date: '2026-12-28', streak_days: 1 },
    { kind: 'exit_line', type: 'close_below', level: 'amber', ref: 'AAL:fail', title: '美國航空：破線', detail: '收盤 12.32 / 線 12.55，連續 8/3 日', triggered_at: '2026-12-17', close_date: '2026-12-24', streak_days: 8 },
    { kind: 'exit_line', type: 'close_below', level: 'amber', ref: '2880:ma200', title: '華南金：跌破 200 日線', detail: '收盤 35.9 / 線 39.84，連續 1/1 日', triggered_at: '2026-12-28', close_date: '2026-12-28', streak_days: 1 },
    { kind: 'exit_line', type: 'dd_from_peak', level: 'red', ref: '2880:dd25', title: '華南金：回檔 25%', detail: '自高點 51.9 回檔 -30.8%（門檻 25%）', triggered_at: '2026-12-17', close_date: '2026-12-28', streak_days: 7 },
    { kind: 'exit_line', type: 'dd_from_peak', level: 'amber', ref: '2891:dd25', title: '中信金：回檔加碼', detail: '自高點 78.7 回檔 -26.0%，達分批加碼條件', triggered_at: '2026-12-28', close_date: '2026-12-28', streak_days: 1 },
    { kind: 'exit_line', type: 'close_below', level: 'red', ref: 'TSLA:fail', title: '特斯拉：破線', detail: '收盤 330 / 線 345，連續 1/1 日', triggered_at: '2026-12-28', close_date: '2026-12-24', streak_days: 1 },
    { kind: 'exit_line', type: 'close_below', level: 'amber', ref: 'MU:fail', title: '美光：破線', detail: '收盤 760 / 線 960，連續 40/2 日', triggered_at: '2026-10-30', close_date: '2026-12-24', streak_days: 40 },
    { kind: 'exit_line', type: 'dd_from_peak', level: 'red', ref: '00881:dd20', title: '00881 回檔檢討', detail: '自高點 57 回檔 -35%（不加碼，僅檢討）', triggered_at: '2026-11-03', close_date: '2026-12-28', streak_days: 38 },
  ];
  const res = classifyV3Decisions(liveItems, ds, localDecided, '2026-12-28', { cashAboveFloor: true });
  // Pending: p1 (+merged 2317:ma60), aal-brent, due review, 2880:ma200 (retriggered MA), 2891:dd25 (retriggered add-eligible drawdown), TSLA:fail (retriggered local decided!)
  assert.deepEqual(res.pending.map((p) => p.id), ['p1', 'aal-brent', 'review-2026-12-28-今日到期檢討', '2880:ma200', '2891:dd25', 'TSLA:fail']);
  assert.equal(res.pending.find((p) => p.id === 'p1').mergedTriggers.length, 1);
  assert.match(res.pending.find((p) => p.id === 'TSLA:fail').shortTitle, /再次觸發/);
  assert.match(res.pending.find((p) => p.id === '2880:ma200').shortTitle, /再次觸發/);
  assert.match(res.pending.find((p) => p.id === '2891:dd25').shortTitle, /再次觸發/);
  // Covered: 2317:all (holiday-safe!), AAL:fail (12/17 acknowledged), 2880:dd25 (persisting drawdown), MU:fail (persisting local decided)
  assert.equal(res.coveredLive.length, 4);
  assert.equal(res.ongoing.length, 1);
});

test('AAL:fail with covered_triggered_at re-triggers when a later episode starts after 12/17', () => {
  const ds = parseDecisionState({
    v3_decision_state: JSON.stringify({
      covered_rules: { 'AAL:fail': { date: '2026-12-11', covered_triggered_at: '2026-12-17' } },
    }),
  });
  const live = [{ kind: 'exit_line', type: 'close_below', level: 'amber', ref: 'AAL:fail', title: '美國航空：破線', detail: '收盤 12.1 / 線 12.55，連續 3/3 日', triggered_at: '2026-12-30', close_date: '2026-12-30', streak_days: 3 }];
  const res = classifyV3Decisions(live, ds, {}, '2026-12-30');
  assert.deepEqual(res.pending.map((p) => p.id), ['AAL:fail']);
  assert.equal(res.pending[0].deadline, '再次觸發');
});

test('computeWeeklyChange uses ONLY Snapshots.net_worth_twd (nwDayChange.week), never Perf_Daily, returns null when missing', () => {
  const perfSeries = [
    { date: '2026-12-21', nav: 11800000 },
    { date: '2026-12-28', nav: 12900000 },
  ];
  assert.equal(computeWeeklyChange(12822191.29, perfSeries, { change_twd: -20514, prev_date: '2026-12-25', week: null }), null);

  const wk = computeWeeklyChange(12822191.29, perfSeries, {
    week: {
      current_date: '2026-12-28',
      current_nw_twd: 12822191.29,
      prev_date: '2026-12-21',
      prev_nw_twd: 13000971.56,
      basis: 'Snapshots.net_worth_twd',
    },
  });
  assert.equal(wk.isWeekly, true);
  assert.equal(Math.round(wk.diffTwd), -178780);
  assert.equal(wk.label, '較 12/21 → 12/28 總淨資產');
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

test('buildV3Holdings reads backend unrealized_pl_twd for 006208/00881 and keeps 2317 missing cost', () => {
  const { rows } = buildV3Holdings([
    { asset_id: 'TW-006208', symbol: 6208, name: '富邦台50', quantity: 6964, avg_cost: 61.1422, cost_basis_twd: 425794, last_price: 199.9, market_value_twd: 1392103.6, unrealized_pl_twd: 966309.6 },
    { asset_id: 'TW-00881', symbol: 881, name: '國泰台灣科技龍頭', quantity: 10000, avg_cost: 3.3935, cost_basis_twd: 33935, last_price: 37.12, market_value_twd: 371200, unrealized_pl_twd: 337265 },
    { asset_id: 'TW-2317', symbol: 2317, name: '鴻海', quantity: 1000, avg_cost: 0, cost_basis_twd: 0, last_price: 223, market_value_twd: 223000, unrealized_pl_twd: 223000 },
  ], [], [], {});
  const r6208 = rows.find((r) => r.assetId === 'TW-006208');
  const r881 = rows.find((r) => r.assetId === 'TW-00881');
  const r2317 = rows.find((r) => r.assetId === 'TW-2317');
  assert.equal(r6208.costKnown, true);
  assert.equal(r6208.pnlTwd, 966309.6);
  assert.ok(r6208.pnlPct > 2.2);
  assert.equal(r881.costKnown, true);
  assert.equal(r881.pnlTwd, 337265);
  assert.equal(r2317.costKnown, false);
  assert.equal(r2317.pnlTwd, null);
});

test('persistent_exception on AAL:fail suppresses future price retriggers while still surfacing manual fundamental alerts', () => {
  const ds = parseDecisionState({
    v3_decision_state: JSON.stringify({
      manual_alerts: [{ id: 'aal-fcf', code: 'AAL', holding: '美國航空', shortTitle: '美國航空｜FY26 自由現金流轉負', sentence: '基本面失效條件觸發' }],
      covered_rules: { 'AAL:fail': { date: '2026-12-11', persistent_exception: true } },
    }),
  });
  const live = [{ kind: 'exit_line', type: 'close_below', level: 'amber', ref: 'AAL:fail', title: '美國航空：破線', detail: '收盤 12.1 / 線 12.55，連續 3/3 日', triggered_at: '2027-01-15', close_date: '2027-01-15', streak_days: 3 }];
  const res = classifyV3Decisions(live, ds, {}, '2027-01-15');
  assert.deepEqual(res.pending.map((p) => p.id), ['aal-fcf']);
  assert.equal(res.pending[0].mergedTriggers.length, 0);
  assert.equal(res.coveredLive.length, 1);
});
