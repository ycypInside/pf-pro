import { h } from '../dom.js';
import { renderAllocation } from './allocation.js';
import { renderFunds } from './funds.js';
import { renderPerformance } from './performance.js';
import { renderPlan } from './plan.js';
import { renderRotation } from './rotation.js';

function segmented(tabs, active, onSelect) {
  return h('div', { class: 'v3-seg', role: 'tablist' }, tabs.map((t) => h('button', {
    type: 'button',
    role: 'tab',
    class: t.key === active ? 'on' : '',
    'aria-selected': t.key === active ? 'true' : 'false',
    onClick: () => onSelect(t.key),
  }, t.label)));
}

export async function renderResearchHub(main, ctx) {
  const sub = (ctx.query && ctx.query.tab) === 'funds' ? 'funds' : 'rotation';
  const host = h('div', { class: 'v3-sub-host' });
  main.append(
    segmented([
      { key: 'rotation', label: '個股分析' },
      { key: 'funds', label: '基金成分' },
    ], sub, (key) => ctx.go('research', { tab: key })),
    host,
  );
  if (sub === 'funds') await renderFunds(host, ctx);
  else await renderRotation(host, ctx);
}

export async function renderPlanHub(main, ctx) {
  const sub = (ctx.query && ['allocation', 'plan', 'performance'].includes(ctx.query.tab)) ? ctx.query.tab : 'allocation';
  const host = h('div', { class: 'v3-sub-host' });
  main.append(
    segmented([
      { key: 'allocation', label: '資產配置' },
      { key: 'plan', label: '定期定額與目標' },
      { key: 'performance', label: '績效' },
    ], sub, (key) => ctx.go('plan', { tab: key })),
    host,
  );
  if (sub === 'plan') await renderPlan(host, ctx);
  else if (sub === 'performance') await renderPerformance(host, ctx);
  else await renderAllocation(host, ctx);
}

export function renderMoreHub(main, ctx) {
  const items = [
    { route: 'entry', title: '記帳', desc: '新增日常收支或投資交易紀錄' },
    { route: 'records', title: '明細', desc: '查詢歷史收支、轉帳與交易明細' },
    { route: 'paper', title: '模擬交易', desc: '觀察 AI 模擬策略績效（與真實帳本隔離）' },
    { route: 'cards', title: '持股卡總表', desc: '一次檢視所有標的的出場與檢討規則' },
    { route: 'settings', title: '設定', desc: '設定資料來源網址與連線密碼' },
  ];
  main.append(
    h('section', { class: 'card' },
      h('h2', { class: 'v3-sec-title' }, '更多功能'),
      h('div', { class: 'v3-menu-list' }, items.map((item) => h('button', {
        type: 'button',
        class: 'v3-menu-item',
        onClick: () => ctx.go(item.route),
      },
      h('div', {},
        h('strong', {}, item.title),
        h('p', { class: 'muted' }, item.desc)),
      h('span', { class: 'v3-chev', 'aria-hidden': 'true' }, '›'))))));
}
