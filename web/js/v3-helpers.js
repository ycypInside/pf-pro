/** Pure helpers for PF PRO v3 mobile UI: leading-zero codes, cost handling, decision classification, weekly NW delta, 4-tier holding sort. */

const DECIDED_KEY = 'pfpro.v3.decided';

/** Preserve leading zeros for Taiwan ETFs (0050, 006208, 00881, 00981A) even when Sheets returns numeric codes. */
export function displaySymbol(assetId, symbol) {
  const aid = String(assetId || '').trim();
  const sym = String(symbol ?? '').trim();
  if (/^TW-00\d+[A-Z]?$/i.test(aid)) return aid.slice(3).toUpperCase();
  if (/^00\d+[A-Z]?$/i.test(sym)) return sym.toUpperCase();
  if (sym) return sym;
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

export function markDecidedLocal(ref, note = '已標記處理') {
  try {
    const map = loadDecidedMap();
    map[String(ref)] = { at: new Date().toISOString().slice(0, 10), note };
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

/**
 * Classify live decision items into:
 * - urgent: freshly triggered price-line exits (consecutive_days <= confirm_days + 5), deduplicated to 1 per card
 * - ongoing: long-standing breaches, drawdown reviews (dd_from_peak), cash brake, stale reminders (all preserved in collapsed drawer)
 * - decided: items locally marked as handled by the user
 */
export function classifyV3Decisions(items, decidedMap = {}) {
  const urgent = [];
  const ongoing = [];
  const decided = [];
  const seenUrgentCards = new Set();

  for (const it of items || []) {
    if (it.kind === 'stale_quote') continue;
    const ref = String(it.ref || it.title || '');
    if (decidedMap[ref]) {
      decided.push(it);
      continue;
    }
    if (it.kind === 'exit_line') {
      const detail = String(it.detail || '');
      const cardKey = ref.split(':')[0] || it.title;
      const ruleId = ref.split(':')[1] || '';
      const dayMatch = detail.match(/連續\s*(\d+)\s*\/\s*(\d+)\s*日/);
      const isDrawdown = detail.includes('自高點') || /^dd\d+/i.test(ruleId);
      const isStaleRule = ruleId === 'stale' || detail.includes('報價日');

      if (!isDrawdown && !isStaleRule && dayMatch) {
        const consec = Number(dayMatch[1]);
        const confirm = Number(dayMatch[2]);
        if (consec <= confirm + 5 && !seenUrgentCards.has(cardKey)) {
          seenUrgentCards.add(cardKey);
          urgent.push({ ...it, badge: it.level === 'red' ? '近期觸發' : '留意確認' });
          continue;
        }
      }
      ongoing.push(it);
      continue;
    }
    if (it.kind === 'dca_paused') {
      ongoing.push(it);
    }
  }

  return { urgent, ongoing, decided };
}

/**
 * Compute real weekly net worth change from performance series (target ~7 days prior, within 5–10 days).
 * Falls back accurately to nwDayChange if no weekly snapshot is available; never invents numbers.
 */
export function computeWeeklyChange(currentNw, perfSeries, nwDayChange) {
  const cur = Number(currentNw);
  const pts = (perfSeries || [])
    .filter((p) => p && p.date && Number.isFinite(Number(p.nav)) && Number(p.nav) > 0)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));

  if (Number.isFinite(cur) && pts.length >= 2) {
    const latest = pts[pts.length - 1];
    const latestMs = Date.parse(latest.date);
    if (Number.isFinite(latestMs)) {
      const targetMs = latestMs - 7 * 86400000;
      let best = null;
      let bestDist = Infinity;
      for (const p of pts) {
        const ms = Date.parse(p.date);
        const daysAgo = (latestMs - ms) / 86400000;
        if (daysAgo >= 5 && daysAgo <= 10) {
          const dist = Math.abs(ms - targetMs);
          if (dist < bestDist) {
            bestDist = dist;
            best = p;
          }
        }
      }
      if (best) {
        const prevNav = Number(best.nav);
        const diffTwd = cur - prevNav;
        return {
          diffTwd,
          diffPct: prevNav > 0 ? diffTwd / prevNav : null,
          label: `較上週 ${formatShortDate(best.date)} 收盤`,
          isWeekly: true,
        };
      }
    }
  }

  if (nwDayChange && nwDayChange.change_twd != null) {
    const diffTwd = Number(nwDayChange.change_twd);
    const diffPct = nwDayChange.change_pct != null ? Number(nwDayChange.change_pct) : null;
    const refLabel = nwDayChange.prev_date ? `較 ${formatShortDate(nwDayChange.prev_date)} 快照` : '較前期快照';
    return { diffTwd, diffPct, label: refLabel, isWeekly: false };
  }

  return null;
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
export function buildV3Holdings(holdings, cards, alerts, decidedMap = {}) {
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
      if (!decidedMap[a.rule_key]) allDecided = false;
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
      statusLabel = `已跌破 ${(bestDist * 100).toFixed(1)}%（已檢視）`;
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
