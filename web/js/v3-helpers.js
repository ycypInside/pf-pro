/** Pure helpers for PF PRO v3 mobile UI: leading-zero codes, cost handling, backend decision-state classification, weekly NW delta, 4-tier holding sort. */

const DECIDED_KEY = 'pfpro.v3.decided';

/** Preserve leading zeros for Taiwan ETFs (0050, 006208, 00881, 00981A) even when Sheets returns numeric codes. */
const TW_ETF_PAD = {
  '50': '0050', '56': '0056', '6208': '006208', '881': '00881', '878': '00878',
  '713': '00713', '919': '00919', '929': '00929', '940': '00940', '631L': '00631L', '981A': '00981A',
};

export function displaySymbol(assetId, symbol) {
  const aid = String(assetId || '').trim();
  const rawSym = String(symbol ?? '').trim();
  const cleanSym = rawSym.replace(/\.TW$/i, '').toUpperCase();
  if (/^TW-00\d+[A-Z]?$/i.test(aid)) return aid.slice(3).toUpperCase();
  if (/^00\d+[A-Z]?$/i.test(cleanSym)) return cleanSym;
  if (TW_ETF_PAD[cleanSym]) return TW_ETF_PAD[cleanSym];
  if (rawSym) return rawSym;
  return aid.replace(/^(TW|US|FUND|BOND)-/i, '');
}

/** True only when a holding has a real positive average cost / cost basis (excludes missing/zero cost like 2317). */
export function hasKnownCost(holding) {
  if (!holding) return false;
  const avg = Number(holding.avg_cost);
  const basis = Number(holding.cost_basis_twd ?? holding.cost_twd);
  if (Number.isFinite(avg) && avg > 0) return true;
  if (Number.isFinite(basis) && basis > 0) return true;
  return false;
}

/** Aggregate investment profit & return excluding holdings whose cost is missing/unrecorded. */
export function computeInvestmentProfit(holdings) {
  let mvTwd = 0;
  let costTwd = 0;
  let pnlTwd = 0;
  const excluded = [];
  for (const h of holdings || []) {
    if (!(Number(h.quantity) > 0)) continue;
    if (!hasKnownCost(h)) {
      excluded.push(h.name || displaySymbol(h.asset_id, h.symbol));
      continue;
    }
    const mv = Number(h.market_value_twd);
    const pnl = Number(h.unrealized_pnl_twd);
    const cb = Number(h.cost_basis_twd ?? (Number.isFinite(mv) && Number.isFinite(pnl) ? mv - pnl : NaN));
    if (!Number.isFinite(mv) || !Number.isFinite(cb) || cb <= 0) continue;
    mvTwd += mv;
    costTwd += cb;
    pnlTwd += Number.isFinite(pnl) ? pnl : (mv - cb);
  }
  return {
    mvTwd,
    costTwd,
    pnlTwd,
    pct: costTwd > 0 ? pnlTwd / costTwd : null,
    excluded,
  };
}

export function loadDecidedMap() {
  try {
    const raw = localStorage.getItem(DECIDED_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function markDecidedLocal(ref, holding = '', choice = '已標記處理') {
  try {
    const map = loadDecidedMap();
    map[String(ref)] = {
      id: String(ref),
      date: new Date().toISOString().slice(0, 10),
      holding: String(holding || ref),
      decision: String(choice || '已標記處理'),
    };
    localStorage.setItem(DECIDED_KEY, JSON.stringify(map));
    return map;
  } catch {
    return {};
  }
}

export function unmarkDecidedLocal(ref) {
  try {
    const map = loadDecidedMap();
    delete map[String(ref)];
    localStorage.setItem(DECIDED_KEY, JSON.stringify(map));
    return map;
  } catch {
    return {};
  }
}

export function formatShortDate(dateStr) {
  const s = String(dateStr || '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return s || '—';
  return `${Number(m[2])}/${Number(m[3])}`;
}

export function formatWan(twd) {
  const n = Number(twd);
  if (!Number.isFinite(n)) return '—';
  return `${(n / 10000).toFixed(1)} 萬`;
}

/** Parse private decision state stored in authenticated Settings (key: v3_decision_state). */
export function parseDecisionState(settings) {
  const empty = { pending: [], watch: [], later: [], decided: [], covered_rules: {} };
  if (!settings) return empty;
  const raw = settings.v3_decision_state;
  if (!raw) return empty;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object') return empty;
    return {
      pending: Array.isArray(parsed.pending) ? parsed.pending : [],
      watch: Array.isArray(parsed.watch) ? parsed.watch : [],
      later: Array.isArray(parsed.later) ? parsed.later : [],
      decided: Array.isArray(parsed.decided) ? parsed.decided : [],
      manual_alerts: Array.isArray(parsed.manual_alerts) ? parsed.manual_alerts : [],
      covered_rules: parsed.covered_rules && typeof parsed.covered_rules === 'object' ? parsed.covered_rules : {},
    };
  } catch {
    return empty;
  }
}

/**
 * Classify decisions using private backend decision state + live alerts (no consecutive-day heuristic):
 * - pending:
 *     1) Active items in decisionState.pending (not yet decided locally)
 *     2) Reviews in decisionState.later whose date <= todayIso (now due)
 *     3) Any NEW or DIFFERENT live price-line exit_line alert whose rule_key is NOT in covered_rules and NOT decided locally
 * - watch: decisionState.watch (or watch_reentry holding cards as fallback)
 * - later: decisionState.later with date > todayIso
 * - decided: locally decided items + decisionState.decided (plus covered live alerts stay out of pending)
 * - ongoing: all other live alerts NOT in covered_rules and NOT in pending (e.g. drawdown reviews, cash brake, stale) — kept accessible in collapsed section and NEVER marked decided
 */
function weekdaysBetween(fromIso, toIso) {
  const from = String(fromIso || '').slice(0, 10);
  const to = String(toIso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from >= to) return 0;
  let n = 0;
  let d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  for (let i = 0; i < 400 && d < end; i++) {
    d = new Date(d.getTime() + 86400000);
    const w = d.getUTCDay();
    if (w !== 0 && w !== 6) n++;
  }
  return n;
}

function parseStreakDays(item) {
  if (Number.isFinite(Number(item && item.streak_days)) && Number(item.streak_days) > 0) {
    return Number(item.streak_days);
  }
  const text = String((item && item.detail) || '');
  const m = text.match(/連續\s*(\d+)(?:\s*\/\s*\d+)?\s*日/);
  return m ? Number(m[1]) : null;
}

/** True if a previously decided covered_rule is STILL the same uninterrupted trigger (not cleared & re-triggered). */
function isCoveredStillPersisting(item, coveredInfo, todayIso) {
  if (!coveredInfo) return false;
  if (coveredInfo.cleared === true) return false;
  const decidedDate = String(coveredInfo.date || coveredInfo.decided_at || '').slice(0, 10);
  const triggeredAt = String((item && item.triggered_at) || '').slice(0, 10);
  if (triggeredAt && decidedDate && triggeredAt > decidedDate) return false;
  const streak = parseStreakDays(item);
  if (streak != null && decidedDate && decidedDate < todayIso) {
    const biz = weekdaysBetween(decidedDate, todayIso);
    // If streak length is <= weekdays elapsed since decision, the condition cleared after the decision and later re-triggered.
    if (biz > 0 && streak <= biz) return false;
  }
  return true;
}

/** True when a drawdown alert satisfies additional-purchase conditions (e.g. buy/add rule & cash above floor). */
function isAddEligibleDrawdown(item, options = {}) {
  if (!item) return false;
  if (item.add_eligible === true) return options.cashAboveFloor !== false;
  const text = `${item.title || ''} ${item.action || ''} ${item.detail || ''}`;
  if (/(不加碼|暫停加碼|停損|減碼|出清)/.test(text)) return false;
  if (/(加碼|分批買|逢低買|回補|可買進)/.test(text)) return options.cashAboveFloor !== false;
  return false;
}

function registerPendingCodes(map, item) {
  const raw = String(item.code || '').trim();
  if (!raw) return;
  for (const part of raw.split(/[\/,\s]+/).filter(Boolean)) {
    const key = displaySymbol('', part).toUpperCase();
    if (!map.has(key)) map.set(key, item);
  }
}

export function classifyV3Decisions(liveItems, decisionState, decidedMap = {}, todayIso = new Date().toISOString().slice(0, 10), options = {}) {
  const ds = decisionState || { pending: [], manual_alerts: [], watch: [], later: [], decided: [], covered_rules: {} };
  const covered = ds.covered_rules || {};

  const pending = [];
  const later = [];
  const ongoing = [];
  const coveredLive = [];
  const decided = [];
  const pendingByCode = new Map();

  // 1. Local decisions first (most recent)
  for (const [ref, rec] of Object.entries(decidedMap || {})) {
    decided.push({
      id: ref,
      date: (rec && rec.date) || todayIso,
      holding: (rec && rec.holding) || ref,
      decision: (rec && (rec.decision || rec.note)) || '已處理',
      local: true,
    });
  }
  // 2. Backend historical decided records
  for (const rec of ds.decided || []) {
    decided.push({
      id: rec.id || `${rec.date}|${rec.holding}`,
      date: rec.date || '',
      holding: rec.holding || '',
      decision: rec.decision || '',
      local: false,
    });
  }

  // 3. Explicit pending items & manual fundamental alerts (e.g. AAL Brent 105-110 / FY26 FCF<0) from private backend Settings
  const curated = [...(ds.pending || []), ...(ds.manual_alerts || [])];
  for (const item of curated) {
    const id = String(item.id || item.shortTitle || item.holding || '');
    if (!id || decidedMap[id]) continue;
    const entry = {
      id,
      code: item.code || '',
      holding: item.holding || '',
      shortTitle: item.shortTitle || item.holding || '',
      deadline: item.deadline || '待決定',
      urgency: item.urgency || 'high',
      sentence: item.sentence || '',
      actions: Array.isArray(item.actions) && item.actions.length ? item.actions : ['標記已處理'],
      source: item.source || '',
      kind: item.kind || 'curated',
      mergedTriggers: [],
    };
    const codeKey = entry.code ? displaySymbol('', entry.code).toUpperCase() : '';
    if (codeKey && pendingByCode.has(codeKey)) {
      const existing = pendingByCode.get(codeKey);
      existing.mergedTriggers.push(entry);
      existing.sentence = `${existing.sentence}；另觸發：${entry.shortTitle}${entry.sentence ? `（${entry.sentence}）` : ''}`;
    } else {
      pending.push(entry);
      registerPendingCodes(pendingByCode, entry);
    }
  }

  // 4. Scheduled reviews: due (date <= today) -> pending; future (date > today) -> later
  for (const rev of ds.later || []) {
    const id = `review-${rev.date}-${rev.title}`;
    if (rev.date && rev.date <= todayIso) {
      if (!decidedMap[id]) {
        pending.push({
          id,
          code: '',
          holding: rev.title || '到期檢討',
          shortTitle: rev.title || '到期檢討',
          deadline: '已到期',
          urgency: 'high',
          sentence: rev.detail || '',
          actions: ['標記已檢討'],
          source: '排定檢討',
          kind: 'due_review',
          mergedTriggers: [],
        });
      }
    } else {
      later.push(rev);
    }
  }

  // 5. Live API alerts:
  //    - covered_rules still persisting -> coveredLive (do NOT re-ask)
  //    - covered_rules cleared & later re-triggered -> Pending again
  //    - different new condition on a holding already in Pending -> MERGE into that holding's Pending item (do NOT hide in collapsed)
  //    - drawdown alert meeting additional-purchase conditions -> Pending (or merged)
  //    - other non-actionable drawdown / brake -> ongoing
  for (const it of liveItems || []) {
    if (it.kind === 'stale_quote') continue;
    const ref = String(it.ref || it.title || '');
    if (decidedMap[ref]) continue;

    if (covered[ref] && isCoveredStillPersisting(it, covered[ref], todayIso)) {
      coveredLive.push({ ...it, coveredInfo: covered[ref] });
      continue;
    }

    if (it.kind === 'exit_line') {
      const detail = String(it.detail || '');
      const rawCardKey = ref.split(':')[0] || it.title;
      const cardKey = displaySymbol('', rawCardKey).toUpperCase();
      const ruleId = ref.split(':')[1] || '';
      const isDrawdown = detail.includes('自高點') || /^dd\d+/i.test(ruleId);
      const isStaleRule = ruleId === 'stale' || detail.includes('報價日');
      const retriggered = !!covered[ref];
      const shouldBePending = !isStaleRule && (!isDrawdown || isAddEligibleDrawdown(it, options));

      if (shouldBePending) {
        if (pendingByCode.has(cardKey)) {
          // Merge different new condition for the same holding into its existing Pending item!
          const existing = pendingByCode.get(cardKey);
          const triggerLabel = it.title || ref;
          existing.mergedTriggers = existing.mergedTriggers || [];
          existing.mergedTriggers.push({ id: ref, title: triggerLabel, detail, retriggered });
          const note = `${retriggered ? '再次觸發' : '另觸發新條件'}：${triggerLabel}${detail ? `（${detail}）` : ''}`;
          existing.sentence = existing.sentence ? `${existing.sentence}；${note}` : note;
        } else {
          const entry = {
            id: ref,
            code: cardKey,
            holding: it.title || cardKey,
            shortTitle: retriggered ? `${it.title || ref}（再次觸發）` : (it.title || ref),
            deadline: retriggered ? '再次觸發' : (isDrawdown ? '可評估加碼' : (it.level === 'red' ? '新觸發' : '留意條件')),
            urgency: it.level === 'red' || retriggered ? 'high' : 'normal',
            sentence: detail || '請檢視最新價格與條件。',
            actions: [isDrawdown ? '評估加碼' : '標記已處理'],
            source: retriggered ? '條件解除後再次觸發' : (isDrawdown ? '回檔達加碼條件' : '即時規則觸發'),
            kind: isDrawdown ? 'drawdown_add' : 'live_trigger',
            assetRef: cardKey,
            mergedTriggers: [],
          };
          pending.push(entry);
          pendingByCode.set(cardKey, entry);
        }
        continue;
      }
      ongoing.push(it);
      continue;
    }

    if (it.kind === 'dca_paused') {
      ongoing.push(it);
    }
  }

  return {
    pending,
    watch: Array.isArray(ds.watch) ? ds.watch : [],
    later,
    decided,
    coveredLive,
    ongoing,
  };
}

/**
 * Compute weekly total net worth change strictly from Snapshots.net_worth_twd (both sides exclude insurance).
 * NEVER falls back to Perf_Daily / investment assets; returns null when weekly snapshot data is missing (UI shows 待補).
 */
export function computeWeeklyChange(currentNw, _perfSeries, nwDayChange) {
  const w = nwDayChange && nwDayChange.week;
  if (!w || w.prev_nw_twd == null || !(Number(w.prev_nw_twd) > 0)) return null;
  const cur = Number.isFinite(Number(currentNw)) ? Number(currentNw) : Number(w.current_nw_twd);
  if (!Number.isFinite(cur)) return null;
  const prev = Number(w.prev_nw_twd);
  const diffTwd = cur - prev;
  const diffPct = prev > 0 ? diffTwd / prev : null;
  const fromLabel = formatShortDate(w.prev_date);
  const toLabel = formatShortDate(w.current_date);
  return {
    diffTwd,
    diffPct,
    prevDate: w.prev_date,
    currentDate: w.current_date,
    label: `較 ${fromLabel} → ${toLabel} 總淨資產`,
    isWeekly: true,
    basis: w.basis || 'Snapshots.net_worth_twd',
  };
}

/** Sum loan balances from accounts (fallback to total_liabilities_twd). */
export function computeLoanBalanceTwd(balances, netWorthObj) {
  let loanSum = 0;
  let found = false;
  for (const b of balances || []) {
    if (b.type === 'loan' || b.account_type === 'loan') {
      const v = Math.abs(Number(b.balance_twd ?? b.balance ?? 0));
      if (Number.isFinite(v)) {
        loanSum += v;
        found = true;
      }
    }
  }
  if (found) return loanSum;
  return Number(netWorthObj && netWorthObj.total_liabilities_twd) || 0;
}

/** Build a compact market price-date summary from live holdings. */
export function summarizePriceDates(rows) {
  let tw = '';
  let us = '';
  let fundMin = '';
  let fundMax = '';
  for (const r of rows || []) {
    const d = String(r.priceDate || '').trim();
    if (!d) continue;
    const aid = String(r.assetId || '');
    if (aid.startsWith('TW-')) {
      if (d > tw) tw = d;
    } else if (aid.startsWith('US-')) {
      if (d > us) us = d;
    } else if (aid.startsWith('FUND-')) {
      if (!fundMin || d < fundMin) fundMin = d;
      if (d > fundMax) fundMax = d;
    }
  }
  const parts = [];
  if (tw) parts.push(`台股 ${formatShortDate(tw)} 收盤`);
  if (us) parts.push(`美股 ${formatShortDate(us)} 收盤`);
  if (fundMax) {
    parts.push(fundMin && fundMin !== fundMax
      ? `基金 ${formatShortDate(fundMin)}–${formatShortDate(fundMax)} 淨值`
      : `基金 ${formatShortDate(fundMax)} 淨值`);
  }
  return parts.join(' · ');
}

/** Merge holdings, cards, and alerts into v3 display rows with 4-tier exit-proximity sort. */
export function buildV3Holdings(holdings, cards, alerts, decidedMap = {}, coveredRules = {}) {
  const cardByAsset = new Map();
  const watchItems = [];
  const soldItems = [];
  for (const c of cards || []) {
    const st = String(c.status || 'active');
    if (st === 'watch_reentry') {
      watchItems.push({ key: String(c.card_key), name: c.name, note: c.note || '觀察再進場條件', card: c });
      continue;
    }
    if (st === 'exited' || st === 'archived') {
      soldItems.push({ key: String(c.card_key), name: c.name, note: c.note || '已出清', card: c });
      continue;
    }
    for (const aid of c.asset_ids || []) cardByAsset.set(String(aid), c);
  }

  const alertsByAsset = new Map();
  for (const a of alerts || []) {
    const keys = [a.asset_id, ...(a.asset_ids || [])].filter(Boolean);
    for (const k of keys) {
      const list = alertsByAsset.get(String(k)) || [];
      list.push(a);
      alertsByAsset.set(String(k), list);
    }
  }

  const grouped = new Map();
  for (const h of holdings || []) {
    if (!(Number(h.quantity) > 0)) continue;
    const aid = String(h.asset_id || '');
    const cur = grouped.get(aid);
    const mv = Number(h.market_value_twd) || 0;
    const qty = Number(h.quantity) || 0;
    const known = hasKnownCost(h);
    const pnl = known && Number.isFinite(Number(h.unrealized_pnl_twd)) ? Number(h.unrealized_pnl_twd) : null;
    const cb = known && Number.isFinite(Number(h.cost_basis_twd)) ? Number(h.cost_basis_twd) : (pnl != null ? mv - pnl : null);
    if (!cur) {
      grouped.set(aid, {
        assetId: aid,
        symbol: displaySymbol(aid, h.symbol),
        name: h.name || displaySymbol(aid, h.symbol),
        currency: h.currency || 'TWD',
        quantity: qty,
        avgCost: known ? Number(h.avg_cost) : null,
        costKnown: known,
        costBasisTwd: cb,
        lastPrice: Number.isFinite(Number(h.last_price)) ? Number(h.last_price) : null,
        priceDate: h.price_date || '',
        marketValueTwd: mv,
        pnlTwd: pnl,
        lots: [h],
      });
    } else {
      const totalQty = cur.quantity + qty;
      if (cur.costKnown && known && cur.avgCost != null && Number.isFinite(Number(h.avg_cost))) {
        cur.avgCost = (cur.avgCost * cur.quantity + Number(h.avg_cost) * qty) / totalQty;
      } else if (!known) {
        cur.costKnown = false;
        cur.avgCost = null;
      }
      cur.quantity = totalQty;
      cur.marketValueTwd += mv;
      if (cur.costBasisTwd != null && cb != null) cur.costBasisTwd += cb;
      if (cur.pnlTwd != null && pnl != null) cur.pnlTwd += pnl;
      else cur.pnlTwd = null;
      cur.lots.push(h);
    }
  }

  const rows = [];
  for (const row of grouped.values()) {
    row.pnlPct = row.costKnown && row.costBasisTwd > 0 && row.pnlTwd != null ? row.pnlTwd / row.costBasisTwd : null;
    const card = cardByAsset.get(row.assetId) || null;
    const rowAlerts = (alertsByAsset.get(row.assetId) || []).filter((a) => a.level === 'red' || a.level === 'amber');
    const activeRules = (card && card.rules || []).filter((r) => r.status === 'active');

    let bestDist = null;
    let bestRule = null;
    let hasTriggered = false;
    let allDecided = rowAlerts.length > 0;

    for (const a of rowAlerts) {
      if (!decidedMap[a.rule_key] && !coveredRules[a.rule_key]) allDecided = false;
      hasTriggered = true;
    }

    for (const r of activeRules) {
      if (r.type === 'close_below' && Number(r.level) > 0 && row.lastPrice != null && row.lastPrice > 0) {
        const dist = (row.lastPrice - Number(r.level)) / Number(r.level);
        if (bestDist === null || Math.abs(dist) < Math.abs(bestDist)) {
          bestDist = dist;
          bestRule = r;
        }
      } else if (r.type === 'dd_from_peak' && Number(r.pct) > 0 && card && Number(card.seed_peak) > 0 && row.lastPrice != null) {
        const triggerPx = Number(card.seed_peak) * (1 - Number(r.pct) / 100);
        const dist = (row.lastPrice - triggerPx) / triggerPx;
        if (bestDist === null || Math.abs(dist) < Math.abs(bestDist)) {
          bestDist = dist;
          bestRule = r;
        }
      }
    }

    let tier = 3;
    let statusLabel = '無價位出場線';
    let tone = 'muted';
    if (hasTriggered && !allDecided) {
      tier = 0;
      tone = rowAlerts.some((a) => a.level === 'red') ? 'red' : 'amber';
      statusLabel = rowAlerts[0].detail || rowAlerts[0].action || '已觸及條件';
    } else if (bestDist !== null && bestDist >= 0) {
      tier = 1;
      tone = bestDist < 0.08 ? 'amber' : 'ok';
      statusLabel = `距條件 +${(bestDist * 100).toFixed(1)}%`;
    } else if (bestDist !== null && bestDist < 0) {
      tier = 2;
      tone = 'decided';
      statusLabel = `已跌破 ${(bestDist * 100).toFixed(1)}%（已決定續抱）`;
    } else if (card && card.note) {
      statusLabel = '基本面條件';
    }

    row.card = card;
    row.alerts = rowAlerts;
    row.bestRule = bestRule;
    row.distPct = bestDist;
    row.tier = tier;
    row.tone = tone;
    row.statusLabel = statusLabel;
    rows.push(row);
  }

  rows.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.tier === 0) {
      const aRed = a.tone === 'red' ? 0 : 1;
      const bRed = b.tone === 'red' ? 0 : 1;
      if (aRed !== bRed) return aRed - bRed;
      return b.marketValueTwd - a.marketValueTwd;
    }
    if (a.tier === 1) return (a.distPct ?? 99) - (b.distPct ?? 99);
    if (a.tier === 2) return Math.abs(a.distPct ?? 99) - Math.abs(b.distPct ?? 99);
    return b.marketValueTwd - a.marketValueTwd;
  });

  return { rows, watchItems, soldItems };
}

/** Extract up to 3 concise bullets from a markdown research report for the single-holding summary. */
export function extractReportSummary(md) {
  if (!md) return [];
  const lines = String(md).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const bullets = [];
  for (const line of lines) {
    if (/^[-*•]\s+/.test(line)) {
      const clean = line.replace(/^[-*•]\s+/, '').replace(/\*\*/g, '').trim();
      if (clean.length >= 6 && clean.length <= 160) bullets.push(clean);
    }
    if (bullets.length >= 3) break;
  }
  if (!bullets.length) {
    for (const line of lines) {
      if (!line.startsWith('#') && !line.startsWith('|') && line.length >= 10) {
        bullets.push(line.replace(/\*\*/g, '').slice(0, 140));
      }
      if (bullets.length >= 3) break;
    }
  }
  return bullets;
}
