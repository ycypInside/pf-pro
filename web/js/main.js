import { clear, h, icon } from './dom.js';
import { renderAllocation } from './pages/allocation.js';
import { renderCards } from './pages/cards.js';
import { renderDashboard } from './pages/dashboard.js';
import { renderEntry } from './pages/entry.js';
import { renderFunds } from './pages/funds.js';
import { renderHoldingDetail } from './pages/holding-detail.js';
import { renderMoreHub, renderPlanHub, renderResearchHub } from './pages/hubs.js';
import { renderPaper } from './pages/paper.js';
import { renderPerformance } from './pages/performance.js';
import { renderPlan } from './pages/plan.js';
import { renderRecords } from './pages/records.js';
import { renderRotation } from './pages/rotation.js';
import { renderSettings } from './pages/settings.js';

const NAV_TABS = [
  { key: 'overview', title: '今天', icon: 'M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z' },
  { key: 'research', title: '研究', icon: 'M6 5h12v14H6zM6 9h12M9 13h6M9 16h4' },
  { key: 'plan', title: '計畫', icon: 'M4 16l4-5 3 3 6-8M5 19h14' },
  { key: 'more', title: '更多', icon: 'M5 7h14M5 12h14M5 17h14' },
];

const PAGES = {
  overview: { title: '今天', tab: 'overview', render: renderDashboard },
  today: { title: '今天', tab: 'overview', render: renderDashboard },
  holding: { title: '持股詳情', tab: 'overview', render: renderHoldingDetail },
  research: { title: '研究', tab: 'research', render: renderResearchHub },
  rotation: { title: '個股分析', tab: 'research', render: renderRotation },
  funds: { title: '基金成分', tab: 'research', render: renderFunds },
  plan: { title: '計畫', tab: 'plan', render: renderPlanHub },
  allocation: { title: '資產配置', tab: 'plan', render: renderAllocation },
  performance: { title: '績效', tab: 'plan', render: renderPerformance },
  more: { title: '更多', tab: 'more', render: renderMoreHub },
  entry: { title: '記帳', tab: 'more', render: renderEntry },
  records: { title: '明細', tab: 'more', render: renderRecords },
  paper: { title: '模擬交易', tab: 'more', render: renderPaper },
  cards: { title: '持股卡總表', tab: 'more', render: renderCards },
  settings: { title: '設定', tab: 'more', render: renderSettings },
};

let generation = 0;

function parseRoute(hash) {
  const raw = (hash || '#/overview').replace(/^#\/?/, '');
  const qIndex = raw.indexOf('?');
  const path = qIndex === -1 ? raw : raw.slice(0, qIndex);
  const queryText = qIndex === -1 ? '' : raw.slice(qIndex + 1);
  const namePart = path.split('/')[0];
  const name = PAGES[namePart] ? namePart : 'overview';
  const query = {};
  for (const [key, value] of new URLSearchParams(queryText)) query[key] = value;
  return { name, query };
}

function hashFor(name, query) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query || {})) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const qs = params.toString();
  return `#/${name}${qs ? `?${qs}` : ''}`;
}

function samePlace(a, b) {
  const keys = new Set([...Object.keys(a.query), ...Object.keys(b.query)]);
  for (const key of keys) if ((a.query[key] || '') !== (b.query[key] || '')) return false;
  return a.name === b.name;
}

function go(name, query) {
  const next = hashFor(name, query);
  if (samePlace(parseRoute(location.hash), parseRoute(next))) render();
  else location.hash = next;
}

function syncOffline() {
  const app = document.querySelector('#app');
  if (!app) return;
  const existing = app.querySelector(':scope > .offline');
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (!offline) {
    if (existing) existing.remove();
    return;
  }
  if (existing) return;
  app.prepend(h('p', { class: 'offline', role: 'status' }, '目前沒有網路。畫面可能不是最新的。'));
}

function render() {
  const gen = ++generation;
  const { name, query } = parseRoute(location.hash);
  const page = PAGES[name];
  document.title = `${page.title} · PF Pro`;
  const app = document.querySelector('#app');
  clear(app);
  const main = h('main', { id: 'main', class: 'main' });
  app.append(
    h('header', { class: 'top v3-top' },
      h('div', { class: 'top-row' },
        h('p', { class: 'brand' }, h('span', { class: 'chop', 'aria-hidden': 'true' }, 'PF'), 'PF Pro'),
        h('button', { type: 'button', class: 'text-btn', onClick: () => render() }, '重新整理')),
      h('h1', { class: 'v3-page-title' }, page.title)),
    main,
    h('nav', { class: 'nav v3-nav-4', 'aria-label': '主要' },
      NAV_TABS.map((item) => h('a', {
        href: `#/${item.key}`,
        class: item.key === page.tab ? 'on' : '',
        'aria-current': item.key === page.tab ? 'page' : false,
      }, icon(item.icon), h('span', {}, item.title)))));
  syncOffline();
  page.render(main, { go, reload: render, alive: () => gen === generation, query });
}

function boot() {
  window.addEventListener('hashchange', render);
  window.addEventListener('online', syncOffline);
  window.addEventListener('offline', syncOffline);
  if (!location.hash) history.replaceState(null, '', '#/overview');
  render();
}

boot();
