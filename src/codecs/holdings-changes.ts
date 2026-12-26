// Ported from the arc app (budgetarc 9d1045423, for 1.0.76): the reading half of
// utils/holdingsChanges.ts, word for word but for `isChange`. Keep in step.
/**
 * Changes to a list of holdings kept by hand. The list is one line in the
 * account's note, so when two phones change it before they have heard of each
 * other, the last one to write wins the whole list. Each change by hand also
 * leaves a record in a note of its own, and the account's note names the latest
 * records its list contains (`#changes:v1:id,id`). What the winning list lacks
 * is added from the records as the app reads it, and so it is here.
 *
 * A record counts whole or not at all. Where arc can't be sure, it changes
 * nothing and says which holdings.
 *
 * Read only: the CLI writes no list, no record and no `#changes:` line.
 */
import { fromCompact, type CompactPosition, type Position } from './holdings-position.js';
import { applyTrade, atShares, reverseTrade, roundQty, type ManualPosition, type TradeLeg } from './manual-trade-math.js';

export const changeNotePrefix = (accountId: string): string => `portfolio-change-${accountId}-`;
const RECORD = '#change:v1:';
const LINE = '#changes:v1:';
const EPSILON = 1e-9;

/**
 * One holding in a change: the shares before and after, the average cost before and after, and what it is when it's new.
 * `t`: the number was meant, though it's the one there was. Without it, the same number is a change of the cost only.
 */
interface HeldChange { s: string; b: number; a: number; bc?: number; ac?: number; p?: CompactPosition; t?: 1 }
/** A trade, or a trade taken back: `tx` is its transaction then, so that two phones taking back the same one do it once. */
export type ChangeLeg = TradeLeg & { undo?: true; tx?: string; realizedCents?: number | null };
export interface HoldingsChange {
  /** The latest records its list had. */
  on: string[];
  h: HeldChange[];
  /** Only trades: two of them on one holding add up. Without, the shares were typed, and that is the number meant. */
  legs?: ChangeLeg[];
}
export type HoldingsChanges = ReadonlyMap<string, HoldingsChange>;

/** Only one that can be read whole: a broken record is left out, it doesn't stop the account from being read. */
function isChange(c: any): c is HoldingsChange {
  return Array.isArray(c?.on) && Array.isArray(c?.h)
    && c.h.every((x: any) => typeof x?.s === 'string' && Number.isFinite(x.b) && Number.isFinite(x.a))
    && (c.legs === undefined || (Array.isArray(c.legs) && c.legs.every((leg: any) =>
      (leg?.side === 'buy' || leg?.side === 'sell') && typeof leg.symbol === 'string' && Number.isFinite(leg.quantity) && Number.isFinite(leg.priceCents))));
}

export function decodeChange(note: string): HoldingsChange | null {
  if (!note.startsWith(RECORD)) return null;
  try {
    const c = JSON.parse(Buffer.from(note.slice(RECORD.length), 'base64').toString('utf8'));
    return isChange(c) ? c : null;
  } catch {
    return null;
  }
}

/** The latest records a note's list contains; null when no arc that knows of them wrote it. */
export function changesInList(note: string | null | undefined): string[] | null {
  const line = (note ?? '').split('\n').map((l) => l.trim()).find((l) => l.startsWith(LINE));
  return line === undefined ? null : line.slice(LINE.length).split(',').filter(Boolean);
}

const key = (symbol: string) => symbol.toUpperCase();
const same = (x: number, y: number) => Math.abs(x - y) <= EPSILON;
const sameCost = (x: number | undefined, y: number | undefined) => x === y || (x != null && y != null && same(x, y));
const costOnly = (x: HeldChange) => same(x.b, x.a) && !x.t;
const sharesOf = (positions: readonly Position[], symbol: string) =>
  positions.reduce((sum, p) => (key(p.symbol) === symbol ? roundQty(sum + p.quantity) : sum), 0);

/** Everything `from` was made on, itself included. */
function historyOf(from: readonly string[], changes: HoldingsChanges): Set<string> {
  const seen = new Set<string>();
  const next = [...from];
  while (next.length > 0) {
    const id = next.pop()!;
    const change = changes.get(id);
    if (!change || seen.has(id)) continue;
    seen.add(id);
    next.push(...change.on);
  }
  return seen;
}

/** The ones no other was made on. */
export function latestOf(ids: Iterable<string>, changes: HoldingsChanges): string[] {
  const all = new Set(ids);
  for (const id of [...all]) for (const before of changes.get(id)?.on ?? []) all.delete(before);
  return [...all].sort();
}

/** Oldest first, never one before what it was made on. */
function inOrder(ids: readonly string[], changes: HoldingsChanges): string[] {
  const left = new Set([...ids].sort());
  const out: string[] = [];
  while (left.size > 0) {
    const next = [...left].find((id) => !changes.get(id)!.on.some((before) => left.has(before))) ?? [...left][0];
    left.delete(next);
    out.push(next);
  }
  return out;
}

/** The list with one holding at another number of shares, valued as the editor would. */
function withShares(positions: readonly Position[], next: ManualPosition, isNew?: CompactPosition): Position[] {
  const at = positions.findIndex((p) => key(p.symbol) === next.symbol);
  if (!(next.quantity > EPSILON)) return positions.filter((_, i) => i !== at);
  const current = at >= 0 ? positions[at] : isNew ? fromCompact(isNew) : null;
  if (!current) throw new Error('unknown holding');
  const position = atShares(current, next);
  return at >= 0 ? positions.map((p, i) => (i === at ? position : p)) : [...positions, position];
}

const manual = (positions: readonly Position[]): ManualPosition[] =>
  positions.map((p) => ({ symbol: key(p.symbol), quantity: p.quantity, costBasis: p.costBasisPrice }));

/** The transactions these took back. */
const takenBack = (ids: Iterable<string>, changes: HoldingsChanges): Set<string> =>
  new Set([...ids].flatMap((id) => changes.get(id)?.legs?.flatMap((leg) => (leg.undo && leg.tx ? [leg.tx] : [])) ?? []));

const legsLeft = (change: HoldingsChange, gone: ReadonlySet<string>) => change.legs!.filter((leg) => !(leg.undo && leg.tx && gone.has(leg.tx)));

/** By how many shares a change moved a holding, where the trades in `gone` were taken back already. Null: not about it. */
function moved(change: HoldingsChange, s: string, gone: ReadonlySet<string>): number | null {
  const x = change.h.find((y) => y.s === s);
  if (!x) return null;
  if (!change.legs) return costOnly(x) ? null : x.a - x.b;
  const twice = change.legs.filter((leg) => leg.undo && leg.tx && gone.has(leg.tx) && key(leg.symbol) === s);
  return roundQty(twice.reduce((sum, leg) => sum + (leg.side === 'buy' ? leg.quantity : -leg.quantity), x.a - x.b)) || null;
}

/** Lists of holdings as records give them. */
class Recorded {
  private readonly histories = new Map<string, Set<string>>();
  private readonly starts = new Map<string, number>();
  constructor(private readonly changes: HoldingsChanges, order: readonly string[]) {
    for (const id of order) for (const { s, b } of changes.get(id)!.h) if (!this.starts.has(s)) this.starts.set(s, b);
  }

  /** What a record was made on. */
  before(id: string): Set<string> {
    let known = this.histories.get(id);
    if (!known) { known = historyOf(this.changes.get(id)!.on, this.changes); this.histories.set(id, known); }
    return known;
  }

  /** The holding before any record. */
  start = (s: string): number => this.starts.get(s) ?? 0;

  /** A holding's shares once `id` is added to a list that has `inList`; NaN where the records don't say. */
  next(s: string, held: number, id: string, inList: ReadonlySet<string>): number {
    const change = this.changes.get(id)!;
    const x = change.h.find((y) => y.s === s);
    if (!x || (!change.legs && costOnly(x))) return held;
    const known = this.before(id);
    const others = [...inList].filter((o) => !known.has(o) && this.changes.get(o)!.h.some((y) => y.s === s));
    const gone = takenBack(others, this.changes);
    if (!others.some((o) => moved(this.changes.get(o)!, s, NONE) !== null)) return x.a;
    if (change.legs) return roundQty(held + (moved(change, s, gone) ?? 0));
    return same(held, x.a) ? held : NaN;
  }

  /** The holdings of a list with these in it, oldest first. */
  shares(order: readonly string[], symbols: Iterable<string>): Map<string, number> {
    const out = new Map([...symbols].map((s): [string, number] => [s, this.start(s)]));
    const inList = new Set<string>();
    for (const id of order) {
      for (const s of out.keys()) out.set(s, this.next(s, out.get(s)!, id, inList));
      inList.add(id);
    }
    return out;
  }

  /**
   * The smallest set of `more` that, on top of a list with `base` in it, gives a list for which `is` holds: any list there
   * was has, with each record, what that one was made on. Null when there is none, or not within reason.
   */
  find(base: readonly string[], more: readonly string[], symbols: readonly string[], is: (shares: Map<string, number>, ids: ReadonlySet<string>) => boolean): Set<string> | null {
    const seen = new Set<string>(['']);
    let lists = [{ ids: new Set<string>(), shares: this.shares(base, symbols) }];
    const all = new Set(more);
    while (lists.length > 0 && seen.size < MOST_LISTS) {
      const next: typeof lists = [];
      for (const { ids, shares } of lists) {
        if (is(shares, ids)) return ids;
        const inList = new Set([...base, ...ids]);
        for (const id of more) {
          if (ids.has(id) || this.changes.get(id)!.on.some((o) => all.has(o) && !ids.has(o))) continue;
          const grown = new Set(more.filter((o) => ids.has(o) || o === id));
          const name = [...grown].join();
          if (seen.has(name)) continue;
          seen.add(name);
          next.push({ ids: grown, shares: new Map([...shares].map(([s, held]): [string, number] => [s, this.next(s, held, id, inList)])) });
        }
      }
      lists = next;
    }
    return null;
  }
}
const NONE: ReadonlySet<string> = new Set();
/** Lists looked at for one answer, and how many of the latest records they are made of. */
const MOST_LISTS = 3_000;
const LATEST = 40;

/**
 * The list with a record's change made to it; null when that isn't sure. `inList`: the records in it. `settled`: holdings
 * a later record settles, by a number entered with this one in view. `before`: the list's own shares of what this one settles.
 */
function added(positions: readonly Position[], id: string, changes: HoldingsChanges, recorded: Recorded, inList: ReadonlySet<string>, settled: ReadonlySet<string>, before: ReadonlyMap<string, number>): Position[] | null {
  const change = changes.get(id)!;
  const known = recorded.before(id);
  const others = [...inList].filter((other) => !known.has(other));
  const gone = takenBack(others, changes);
  const already = new Set<string>();
  for (const x of change.h) {
    const { s, b, a } = x;
    if (settled.has(s) || (!change.legs && costOnly(x))) continue;
    const held = sharesOf(positions, s);
    // One trade taken back on two of them is taken back once.
    const once = takenBack(known, changes);
    const theirs = others.flatMap((other) => {
      const o = changes.get(other)!;
      const by = moved(o, s, once);
      for (const tx of takenBack([other], changes)) once.add(tx);
      return by === null ? [] : [{ by, id: other, typed: !o.legs, from: o.h.find((y) => y.s === s)!.b }];
    });
    if (change.legs) {
      const mine = moved(change, s, gone);
      if (mine === null) continue;
      if (theirs.some((o) => o.typed)) return null;
      const expected = roundQty(theirs.reduce((sum, o) => sum + o.by, b));
      if (same(held, expected)) continue;
      // Prices brought its shares to the other phone before it: the other's own record began with them.
      if (!same(held, expected + mine) || !theirs.some((o) => same(o.from, recorded.shares(inOrder([...recorded.before(o.id)], changes), [s]).get(s)! + mine))) return null;
      already.add(s);
    } else if (same(held, a) ? theirs.some((o) => !o.typed) : theirs.length > 0 || !(same(held, b) || before.get(s) === held)) {
      return null;
    }
  }
  try {
    if (change.legs) {
      const legs = legsLeft(change, gone).filter((leg) => !settled.has(key(leg.symbol)) && !already.has(key(leg.symbol)));
      const about = new Set(legs.map((leg) => key(leg.symbol)));
      const after = legs.reduce((held, leg) => (leg.undo ? reverseTrade(held, leg) : applyTrade(held, leg).positions), manual(positions));
      const left = new Map(after.map((p) => [p.symbol, p]));
      return change.h.filter(({ s }) => about.has(s)).reduce<Position[]>((list, { s, p }) => withShares(list, left.get(s) ?? { symbol: s, quantity: 0 }, p), [...positions]);
    }
    return change.h.reduce<Position[]>((list, x) => {
      const { s, bc, ac, p } = x;
      if (settled.has(s)) return list;
      const current = list.find((y) => key(y.symbol) === s);
      if (costOnly(x) && !current) return list;
      const a = costOnly(x) ? current!.quantity : x.a;
      const cost = current && !sameCost(current.costBasisPrice, bc) ? current.costBasisPrice : ac;
      return current && same(current.quantity, a) && sameCost(cost, current.costBasisPrice) ? list : withShares(list, { symbol: s, quantity: a, costBasis: cost }, p);
    }, [...positions]);
  } catch {
    // More sold on the two together than there was.
    return null;
  }
}

/** Which of the missing records a list written by prices already has: the server had them before this list's phone did. */
function broughtByPrices(positions: readonly Position[], inList: readonly string[], missing: readonly string[], changes: HoldingsChanges, recorded: Recorded): Set<string> {
  const symbols = [...new Set(missing.flatMap((id) => changes.get(id)!.h.map(({ s }) => s)))];
  return recorded.find(inList, missing.slice(0, LATEST), symbols, (shares) => symbols.every((s) => same(sharesOf(positions, s), shares.get(s)!))) ?? new Set();
}

export interface MergedHoldings {
  positions: Position[];
  /** The latest records in `positions`, for its note. */
  heads: string[];
  /** A record was added: the note's own list is behind this one. */
  merged: boolean;
  /** Holdings changed on two phones where arc can't tell the shares. */
  unsure: string[];
}

/** The winning list and what it lacks. `heads`: changesInList of its note; `priced`: prices wrote it last. */
export function mergeHoldings(params: { positions: readonly Position[]; heads: readonly string[] | null; priced: boolean; changes: HoldingsChanges }): MergedHoldings {
  const { changes } = params;
  const inNote = historyOf(params.heads ?? [], changes);
  const missing = inOrder([...changes.keys()].filter((id) => !inNote.has(id)), changes);
  const asIs = { positions: [...params.positions], heads: [...params.heads ?? []], merged: false };
  if (missing.length === 0) return { ...asIs, unsure: [] };
  // Its list was made on a record that is gone (KEEP_MS): what it has of the others can't be known.
  if ((params.heads ?? []).some((id) => !changes.has(id))) return { ...asIs, unsure: [...new Set(missing.flatMap((id) => changes.get(id)!.h.map(({ s }) => s)))].sort() };
  const had = inOrder([...inNote], changes);
  const recorded = new Recorded(changes, inOrder([...changes.keys()], changes));
  const brought = params.priced ? broughtByPrices(asIs.positions, had, missing, changes, recorded) : new Set<string>();
  const toAdd = missing.filter((id) => !brought.has(id));
  // A number entered with other records in view answers for them, also in a list that has heard of none of it.
  const answers = new Set(toAdd.filter((id) => !changes.get(id)!.legs));
  for (;;) {
    const settledBy = (id: string) => new Set([...answers].flatMap((t) => (recorded.before(t).has(id) ? changes.get(t)!.h.filter((x) => !costOnly(x)).map(({ s }) => s) : [])));
    const own = recorded.shares([...had, ...brought], new Set([...answers].flatMap((t) => changes.get(t)!.h.map(({ s }) => s))));
    const inList = new Set([...inNote, ...brought]);
    const unsure = new Set<string>();
    let positions = asIs.positions;
    let failed: string | undefined;
    for (const id of toAdd) {
      const change = changes.get(id)!;
      const next = change.on.some((before) => changes.has(before) && !inList.has(before))
        ? null
        : added(positions, id, changes, recorded, inList, settledBy(id), answers.has(id) ? own : new Map());
      if (!next) {
        for (const { s } of change.h) unsure.add(s);
        if (answers.has(id)) failed ??= id;
        continue;
      }
      positions = next;
      inList.add(id);
    }
    // It isn't sure itself: then it answers for nothing.
    if (failed) { answers.delete(failed); continue; }
    const merged = inList.size > inNote.size;
    return { positions, heads: merged ? latestOf(inList, changes) : asIs.heads, merged, unsure: [...unsure].sort() };
  }
}
