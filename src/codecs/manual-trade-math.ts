// Ported from the arc app (budgetarc 9d1045423, for 1.0.76): the part of
// utils/manualTradeMath.ts the merge of two phones' holdings uses. Keep in step.
import type { Position } from './holdings-position.js';

export interface ManualPosition {
  symbol: string;
  quantity: number;
  /** Average cost per unit, cents (fractional allowed). Undefined = unknown. */
  costBasis?: number;
}

export interface TradeLeg {
  side: 'buy' | 'sell';
  symbol: string;
  quantity: number;
  /** Price per unit, cents (fractional allowed). */
  priceCents: number;
}

/** More sold, or taken back, than there is. */
export class TradeMathFailure extends Error {}

const QTY_EPSILON = 1e-9;

/** Quantities to 8 decimal places — a satoshi — so float noise never accrues. */
export function roundQty(q: number): number {
  return Math.round(q * 1e8) / 1e8;
}

/** Cents to six decimal places: exact for anything a price feed quotes. */
export function roundCents(c: number): number {
  return Math.round(c * 1e6) / 1e6;
}

/** Apply one trade. Returns the new positions and the realised gain (cents, sells only). */
export function applyTrade(
  positions: ManualPosition[],
  trade: TradeLeg,
): { positions: ManualPosition[]; realizedCents: number | null } {
  const next = positions.map((p) => ({ ...p }));
  const idx = next.findIndex((p) => p.symbol === trade.symbol);
  const qty = roundQty(trade.quantity);

  if (trade.side === 'buy') {
    if (idx < 0) {
      next.push({ symbol: trade.symbol, quantity: qty, costBasis: roundCents(trade.priceCents) });
      return { positions: next, realizedCents: null };
    }
    const p = next[idx];
    const newQty = roundQty(p.quantity + qty);
    // An unknown average stays unknown: blending the new price into a missing
    // one would invent a basis for the shares bought earlier.
    const costBasis = p.costBasis == null || newQty <= 0
      ? p.costBasis
      : roundCents((p.quantity * p.costBasis + qty * trade.priceCents) / newQty);
    next[idx] = { ...p, quantity: newQty, costBasis };
    return { positions: next, realizedCents: null };
  }

  if (idx < 0) throw new TradeMathFailure('noneHeld');
  const p = next[idx];
  if (qty > p.quantity + QTY_EPSILON) {
    throw new TradeMathFailure('onlyHold');
  }
  const realizedCents = p.costBasis == null
    ? null
    : Math.round(qty * (trade.priceCents - p.costBasis));
  const remaining = roundQty(p.quantity - qty);
  if (remaining <= QTY_EPSILON) next.splice(idx, 1);
  else next[idx] = { ...p, quantity: remaining };
  return { positions: next, realizedCents };
}

/**
 * Undo one trade. `realizedCents` is what the sell booked (from its note);
 * it recovers the average cost of a position the sell closed completely.
 */
export function reverseTrade(
  positions: ManualPosition[],
  trade: TradeLeg & { realizedCents?: number | null },
): ManualPosition[] {
  const next = positions.map((p) => ({ ...p }));
  const idx = next.findIndex((p) => p.symbol === trade.symbol);
  const qty = roundQty(trade.quantity);

  if (trade.side === 'sell') {
    if (idx >= 0) {
      next[idx] = { ...next[idx], quantity: roundQty(next[idx].quantity + qty) };
      return next;
    }
    const costBasis = trade.realizedCents != null && qty > 0
      ? roundCents(trade.priceCents - trade.realizedCents / qty)
      : undefined;
    next.push({ symbol: trade.symbol, quantity: qty, ...(costBasis != null && costBasis >= 0 ? { costBasis } : {}) });
    return next;
  }

  // Undo a buy: the shares must still be there to take back.
  if (idx < 0 || next[idx].quantity + QTY_EPSILON < qty) {
    throw new TradeMathFailure('laterSells');
  }
  const p = next[idx];
  const remaining = roundQty(p.quantity - qty);
  if (remaining <= QTY_EPSILON) {
    next.splice(idx, 1);
    return next;
  }
  let costBasis = p.costBasis;
  if (p.costBasis != null) {
    const unwound = (p.quantity * p.costBasis - qty * trade.priceCents) / remaining;
    // A later trade can leave the weighted mean un-unwindable (a negative
    // average). Keep the current one rather than write nonsense.
    if (Number.isFinite(unwound) && unwound >= 0) costBasis = roundCents(unwound);
  }
  next[idx] = { ...p, quantity: remaining, costBasis };
  return next;
}

/**
 * Whether a holding's value is its average cost rather than a price anyone
 * fetched (F132). Flagged since then; before it, a manual stand-in priced at
 * exactly its cost with no previous close is the same thing, and reads so.
 */
export function isValuedAtCost(pos: Pick<Position, 'valuedAtCost' | 'costBasisPrice' | 'markPrice' | 'prevClose' | 'dayPct' | 'prediction'>): boolean {
  // A prediction is priced by its market, at what was paid for it too.
  if (pos.prediction) return false;
  if (pos.valuedAtCost) return true;
  return pos.costBasisPrice != null && pos.markPrice > 0 && pos.markPrice === pos.costBasisPrice
    && pos.prevClose == null && pos.dayPct == null;
}

/**
 * A holding the list has, at another number of shares: projectHoldings of the
 * app for one held symbol. Its last price stays and its value goes with the
 * shares; one valued at cost is worth its new average cost.
 */
export function atShares(prev: Position, next: ManualPosition): Position {
  const { costBasisMoney: _money, unrealizedPnl: _gain, costBasisPrice: _cost, ...rest } = prev;
  const cost = next.costBasis != null ? { costBasisPrice: next.costBasis } : {};
  if (!isValuedAtCost(prev)) {
    return {
      ...rest,
      quantity: next.quantity,
      marketValue: prev.quantity > 0 ? Math.round((prev.marketValue * next.quantity) / prev.quantity) : prev.marketValue,
      ...cost,
    };
  }
  const { valuedAtCost: _flag, ...base } = rest;
  if (next.costBasis == null) return { ...base, quantity: next.quantity, markPrice: 0, marketValue: 0 };
  return { ...base, quantity: next.quantity, ...cost, markPrice: next.costBasis, marketValue: Math.round(next.costBasis * next.quantity), valuedAtCost: true };
}
