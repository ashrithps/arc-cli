/**
 * Portfolio operations for Actual Budget.
 *
 * Investment data lives entirely inside the Actual budget — there is NO
 * external brokerage API at read time. Two on-budget conventions carry it:
 *
 *   1. **Account notes** (the `notes` AQL table, keyed by account UUID) hold a
 *      machine-readable `#investment:` line that marks an account as an
 *      investment account, plus an optional `#hold:v1:<base64>` line that
 *      encodes the current holdings snapshot (a `CompactPosition[]`).
 *
 *   2. **Transactions** tagged `#act:<kind>` form the trade / activity ledger.
 *      Trades may live on the investment (portfolio) account itself OR on its
 *      paired cash account (the `paired:` UUID from the `#investment:` line),
 *      so we read both and dedupe by transaction id.
 *
 * A third kind of note, `portfolio-change-{accountId}-{id}` (arc 1.0.76), records
 * one change by hand. When two phones changed an account's holdings while
 * offline, its list can lack one phone's change: `readHoldings` adds it from the
 * records, as the app does (codecs/holdings-changes.ts). Every reader of holdings
 * goes through it, never through `parseHoldings` alone.
 *
 * Everything here is READ-ONLY. Money values decoded from the holdings blob
 * and from transactions are integer CENTS (minor units), matching the rest of
 * arc — callers divide by 100 / reuse `formatCurrency` for display.
 *
 * This mirrors the encoding written by the arc mobile app (the same
 * `#investment:` / `#hold:v1:` / `#act:` wire format), so all surfaces agree.
 */
import type { ActualClient } from '../client.js';
import { changeNotePrefix, changesInList, decodeChange, mergeHoldings, type HoldingsChange, type HoldingsChanges } from '../codecs/holdings-changes.js';
import { fromCompact, toCompact, type CompactPosition as HoldLine } from '../codecs/holdings-position.js';

// ── Types ─────────────────────────────────────────────────────────────────────

export type InvestmentType = 'stock' | 'crypto';
export type InvestmentMode = 'simple' | 'detailed';
export type AssetClass =
  | 'STK' | 'ETF' | 'FUND' | 'OPT' | 'CRYPTO' | 'BOND' | 'CASH';

export interface InvestmentMeta {
  /** Account UUID (the holdings/portfolio account). */
  accountId: string;
  /** Resolved account name. */
  accountName: string;
  type: InvestmentType;
  /** Paired cash account UUID (where buy/sell cash legs land), if any. */
  pairedAccountId?: string;
  mode: InvestmentMode;
  /** Data source: manual | ibkr_flex | screenshot | … */
  src?: string;
  /** Last-known snapshot date (YYYY-MM-DD), if present. */
  asOf?: string;
  /** Whether the `act:1` (active) flag is set. */
  active: boolean;
  /** What it holds, with what another phone changed; null without a readable `#hold:v1:` line. */
  positions: Position[] | null;
  /** Symbols changed on two phones where arc can't tell the shares. `positions` has the list's own. */
  unsure: string[];
}

/** A decoded holding (all money fields are integer CENTS). */
export interface Position {
  symbol: string;
  assetClass: AssetClass;
  quantity: number;
  currency: string;
  /** Market price per unit, in cents. */
  markPrice: number;
  /** Market value, in cents. */
  marketValue: number;
  /** Cost basis per unit, in cents (if known). */
  costBasisPrice?: number;
  /** Total cost basis money, in cents (if known). */
  costBasisMoney?: number;
  /** Unrealized P/L, in cents (if known). */
  unrealizedPnl?: number;
  /** Previous close, in cents (if known). */
  prevClose?: number;
  /** Day change percent (number, e.g. 1.2 for +1.2%). */
  dayPct?: number;
  name?: string;
  exchange?: string;
  conid?: string | number;
  optRight?: 'C' | 'P';
  optStrike?: number;
  optExpiry?: string;
  multiplier?: number;
}

export type TradeKind =
  | 'buy' | 'sell' | 'commission' | 'fee' | 'tax'
  | 'realized' | 'dividend' | 'interest' | 'deposit' | 'withdrawal' | 'other';

export interface Trade {
  id: string;
  date: string;
  /** Symbol token parsed from the START of the note (may be empty). */
  symbol: string;
  kind: TradeKind;
  /** Note with the `#act:<kind>` token stripped and trailing ` |` cleaned. */
  detail: string;
  /** Amount in integer CENTS (Actual minor units). */
  amount: number;
  account: string;
  accountId: string;
}

export interface HoldingRow extends Position {
  /** Unrealized P/L as a percent of cost basis (number, e.g. 12.5). */
  unrealizedPnlPct?: number;
  accountId: string;
  account: string;
  /** Changed on two phones and arc can't tell the shares: these are the list's own. Absent otherwise. */
  needsCheck?: true;
}

/** What to say of holdings with `needsCheck`. */
export const NEEDS_CHECK = 'Changed on two phones. Check the shares in arc.';

// ── #investment: / #hold:v1: parsing ───────────────────────────────────────────
//
// Ported verbatim from the arc mobile app so the wire format stays in lockstep.

const INVESTMENT_LINE = /#investment:/;

/**
 * Parse the `#investment:` metadata out of an account note. Exported for unit
 * tests; production callers go through `getInvestmentAccounts`.
 */
export function parseInvestmentLine(note: string): Omit<InvestmentMeta, 'accountId' | 'accountName' | 'positions' | 'unsure'> | null {
  if (!INVESTMENT_LINE.test(note)) return null;
  const type = (note.match(/#investment:(stock|crypto)/)?.[1] as InvestmentType) ?? 'stock';
  const pairedAccountId = note.match(/\|paired:([a-f0-9-]+)/)?.[1];
  const mode = (note.match(/\|mode:(simple|detailed)/)?.[1] as InvestmentMode) ?? 'simple';
  const src = note.match(/\|src:([a-z0-9_-]+)/)?.[1];
  const asOf = note.match(/\|asOf:(\d{4}-\d{2}-\d{2})/)?.[1];
  const active = /\|act:1\b/.test(note);
  return { type, pairedAccountId, mode, src, asOf, active };
}

/** Short-key compact wire shape written by the mobile app's #hold encoder. */
interface CompactPosition {
  s: string;
  ac: AssetClass;
  q: number;
  cur: string;
  p: number;
  mv: number;
  cb?: number;
  cbp?: number;
  upnl?: number;
  pc?: number;
  dp?: number;
  n?: string;
  ex?: string;
  cid?: string | number;
  or?: 'C' | 'P';
  os?: number;
  oe?: string;
  mul?: number;
}

function expandCompact(c: CompactPosition): Position {
  return {
    symbol: c.s,
    assetClass: c.ac,
    quantity: c.q,
    currency: c.cur,
    markPrice: c.p,
    marketValue: c.mv,
    costBasisMoney: c.cb,
    costBasisPrice: c.cbp,
    unrealizedPnl: c.upnl,
    prevClose: c.pc,
    dayPct: c.dp,
    name: c.n,
    exchange: c.ex,
    conid: c.cid,
    optRight: c.or,
    optStrike: c.os,
    optExpiry: c.oe,
    multiplier: c.mul,
  };
}

/** The `#hold:v1:<base64>` line of an account note; null (never throws) when it is absent or malformed. */
function decodeHoldLine(note: string): CompactPosition[] | null {
  if (!note) return null;
  const line = note
    .split('\n')
    .map(l => l.trim())
    .find(l => l.startsWith('#hold:v1:'));
  if (!line) return null;
  try {
    const b64 = line.slice('#hold:v1:'.length);
    const json = Buffer.from(b64, 'base64').toString('utf8');
    const parsed = JSON.parse(json) as CompactPosition[];
    if (!Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * The positions in an account note's own list. What another phone changed can
 * be missing from it: production callers go through `readHoldings`.
 */
export function parseHoldings(note: string): Position[] | null {
  try {
    return decodeHoldLine(note)?.map(expandCompact) ?? null;
  } catch {
    return null;
  }
}

/**
 * An account's holdings from its note and the records of its changes. Only a
 * list kept by hand is merged: a broker's or an exchange's own is the truth.
 */
export function readHoldings(note: string, changes: HoldingsChanges): Pick<InvestmentMeta, 'positions' | 'unsure'> {
  const positions = parseHoldings(note);
  const line = parseInvestmentLine(note);
  if (!positions || changes.size === 0 || line?.mode !== 'detailed' || line.active || (line.src ?? 'manual') !== 'manual') {
    return { positions, unsure: [] };
  }
  const { positions: list, merged, unsure } = mergeHoldings({
    positions: (decodeHoldLine(note) as unknown as HoldLine[]).map(fromCompact),
    heads: changesInList(note),
    priced: line.asOf !== undefined,
    changes,
  });
  return { positions: merged ? list.map((p) => expandCompact(toCompact(p) as CompactPosition)) : positions, unsure };
}

// ── Account-note discovery (the `notes` AQL table) ──────────────────────────────

interface NoteRow {
  id: string;
  note: string;
}

/** Strip an optional `account-` prefix to recover the bare account UUID. */
function noteIdToAccountId(id: string): string {
  return id.replace(/^account-/, '');
}

/** The account notes with an `#investment:` line, and the records of changes by hand of one account. */
async function readNotes(client: ActualClient): Promise<{ accounts: NoteRow[]; changesOf: (accountId: string) => HoldingsChanges }> {
  const res: any = await client.api.aqlQuery(
    client.api.q('notes').select(['id', 'note']),
  );
  const rows: Array<{ id: string; note: string }> = res?.data ?? [];
  const notes = rows.filter(r => r && typeof r.note === 'string');
  const records = notes.filter(r => r.id.startsWith('portfolio-change-'));
  return {
    accounts: notes.filter(r => r.note.includes('#investment:')),
    changesOf: (accountId) => {
      const prefix = changeNotePrefix(accountId);
      const changes = new Map<string, HoldingsChange>();
      for (const r of records) {
        const change = r.id.startsWith(prefix) ? decodeChange(r.note) : null;
        if (change) changes.set(r.id.slice(prefix.length), change);
      }
      return changes;
    },
  };
}

// ── Investment account discovery ────────────────────────────────────────────────

/**
 * Return every DETAILED investment account in the active budget, joined with
 * its parsed `#investment:` metadata and resolved name. Only accounts whose
 * note carries `#investment:` are considered investment accounts.
 */
export async function getInvestmentAccounts(client: ActualClient): Promise<InvestmentMeta[]> {
  client.ensureConnected();
  const [notes, accounts] = await Promise.all([
    readNotes(client),
    client.api.getAccounts(),
  ]);
  const nameById = new Map<string, string>(
    accounts.map((a: any) => [a.id, a.name]),
  );

  const metas: InvestmentMeta[] = [];
  for (const row of notes.accounts) {
    const accountId = noteIdToAccountId(row.id);
    const parsed = parseInvestmentLine(row.note);
    if (!parsed) continue;
    // Skip orphaned notes whose account no longer exists (a deleted account that
    // left its #investment note behind) — they'd otherwise show as a bare UUID.
    const accountName = nameById.get(accountId);
    if (accountName === undefined) continue;
    metas.push({
      accountId,
      accountName,
      ...parsed,
      ...readHoldings(row.note, notes.changesOf(accountId)),
    });
  }
  return metas;
}

function isDetailed(m: InvestmentMeta): boolean {
  return m.mode === 'detailed';
}

// ── Holdings ────────────────────────────────────────────────────────────────────

function withPnlPct(p: Position): HoldingRow {
  const cost = p.costBasisMoney
    ?? (p.costBasisPrice != null ? Math.round(p.costBasisPrice * p.quantity) : undefined);
  let unrealizedPnlPct: number | undefined;
  if (p.unrealizedPnl != null && cost != null && cost !== 0) {
    unrealizedPnlPct = (p.unrealizedPnl / Math.abs(cost)) * 100;
  }
  return { ...p, unrealizedPnlPct } as HoldingRow;
}

/**
 * List holdings across all DETAILED investment accounts (or one account when
 * `accountId` is given). Each row is a `Position` augmented with its account
 * and an unrealized-P/L percent.
 */
export async function listHoldings(
  client: ActualClient,
  accountId?: string,
): Promise<HoldingRow[]> {
  client.ensureConnected();
  const metas = (await getInvestmentAccounts(client)).filter(isDetailed);
  const scoped = accountId ? metas.filter(m => m.accountId === accountId) : metas;

  const rows: HoldingRow[] = [];
  for (const meta of scoped) {
    for (const p of meta.positions ?? []) {
      const row = withPnlPct(p);
      row.accountId = meta.accountId;
      row.account = meta.accountName;
      if (meta.unsure.length > 0 && meta.unsure.includes(p.symbol.toUpperCase())) row.needsCheck = true;
      rows.push(row);
    }
  }
  return rows;
}

/** An account with holdings changed on two phones where arc can't tell the shares. */
export interface AccountToCheck {
  accountId: string;
  account: string;
  /** Upper case. One the list no longer has can be among them. */
  symbols: string[];
}

/** The accounts whose holdings wait for a look in arc (one account when `accountId` is given). */
export async function holdingsToCheck(client: ActualClient, accountId?: string): Promise<AccountToCheck[]> {
  return (await getInvestmentAccounts(client))
    .filter(m => isDetailed(m) && m.unsure.length > 0 && (!accountId || m.accountId === accountId))
    .map(m => ({ accountId: m.accountId, account: m.accountName, symbols: m.unsure }));
}

/** Asked for a holding no list has, but that arc is unsure about: not the same as not held. */
export interface HoldingToCheck {
  holding: null;
  needsCheck: true;
  message: string;
  accounts: AccountToCheck[];
}

export interface HoldingDetail {
  holding: HoldingRow;
  /** Allocation % of this holding's market value vs. its account's total. */
  allocationPct: number;
  trades: Trade[];
}

/**
 * Detail for a single holding (matched by symbol, case-insensitive). Includes
 * allocation % within its account plus its trade ledger (same data as
 * `listTrades({ symbol })`). Returns null if no matching holding is found, or
 * what to check when a list lacks it only because two phones disagreed.
 */
export async function getHolding(
  client: ActualClient,
  symbol: string,
  accountId?: string,
): Promise<HoldingDetail | HoldingToCheck | null> {
  client.ensureConnected();
  const holdings = await listHoldings(client, accountId);
  const needle = symbol.toLowerCase();
  const holding = holdings.find(h => h.symbol.toLowerCase() === needle);
  if (!holding) {
    const accounts = (await holdingsToCheck(client, accountId)).filter(a => a.symbols.includes(symbol.toUpperCase()));
    return accounts.length > 0 ? { holding: null, needsCheck: true, message: NEEDS_CHECK, accounts } : null;
  }

  // Allocation within the holding's own account.
  const sameAccount = holdings.filter(h => h.accountId === holding.accountId);
  const accountTotal = sameAccount.reduce((s, h) => s + (h.marketValue || 0), 0);
  const allocationPct = accountTotal !== 0
    ? (holding.marketValue / accountTotal) * 100
    : 0;

  const trades = await listTrades(client, { symbol, account: holding.accountId });
  return { holding, allocationPct, trades };
}

// ── Trades / activity ledger ────────────────────────────────────────────────────

const ACT_TOKEN = /#act:(buy|sell|commission|fee|tax|realized|dividend|interest|deposit|withdrawal|other)/;

/** Clean a trade note for display: strip `#act:<kind>` and any trailing ` |`. */
function cleanTradeDetail(note: string): string {
  return note
    .replace(/#act:\w+/g, '')
    .replace(/\s*\|\s*$/, '')
    .trim();
}

/**
 * The symbol is embedded at the START of the note, e.g.
 *   "AMZN  280121C00220000 Sell -1 @ 81.33 #act:sell"  → "AMZN"
 *   "SOL Buy 5 @ 70.00 #act:buy"                        → "SOL"
 * We take the first whitespace-delimited token.
 */
function symbolFromNote(note: string): string {
  const first = (note || '').trim().split(/\s+/)[0] ?? '';
  return first.startsWith('#') ? '' : first;
}

const OUTFLOW_KINDS = new Set<TradeKind>(['buy', 'commission', 'fee', 'tax', 'withdrawal']);
const INFLOW_KINDS = new Set<TradeKind>(['sell', 'dividend', 'interest', 'deposit']);

/**
 * Normalize a transfer leg's signed amount to a cash-direction sign by kind, so
 * a buy/cost reads negative and a sell/income reads positive regardless of which
 * leg (portfolio vs cash) we kept. `realized`/`other` keep their raw sign.
 */
function normalizeTradeAmount(kind: TradeKind, amount: number): number {
  const abs = Math.abs(amount);
  if (OUTFLOW_KINDS.has(kind)) return -abs;
  if (INFLOW_KINDS.has(kind)) return abs;
  return amount;
}

export interface TradeOptions {
  symbol?: string;
  /** Already-resolved account UUID to scope to one investment account. */
  account?: string;
  kind?: TradeKind;
  start?: string;
  end?: string;
}

/**
 * The trade / activity ledger. For each in-scope investment account AND its
 * paired cash account we pull transactions, keep those tagged `#act:<kind>`,
 * and dedupe by transaction id (a trade may appear on both accounts).
 */
export async function listTrades(
  client: ActualClient,
  opts: TradeOptions = {},
): Promise<Trade[]> {
  client.ensureConnected();
  const { symbol, account, kind, start, end } = opts;

  const metas = await getInvestmentAccounts(client);
  const scopedMetas = account ? metas.filter(m => m.accountId === account) : metas;

  const accounts = await client.api.getAccounts();
  const nameById = new Map<string, string>(accounts.map((a: any) => [a.id, a.name]));

  // Build the set of (accountId → owning investment account) pairs to scan:
  // the portfolio account itself plus its paired cash account. We attribute a
  // trade to the portfolio account regardless of which side it was found on.
  const scanTargets: Array<{ scanId: string; ownerId: string; ownerName: string }> = [];
  const seenScan = new Set<string>();
  for (const meta of scopedMetas) {
    for (const id of [meta.accountId, meta.pairedAccountId].filter(Boolean) as string[]) {
      const key = `${meta.accountId}:${id}`;
      if (seenScan.has(key)) continue;
      seenScan.add(key);
      scanTargets.push({ scanId: id, ownerId: meta.accountId, ownerName: meta.accountName });
    }
  }

  const needle = symbol?.toLowerCase();
  const byId = new Map<string, Trade>();

  for (const target of scanTargets) {
    let txns: any[];
    try {
      txns = await (client.api as any).getTransactions(target.scanId, start, end);
    } catch {
      continue;
    }
    for (const t of txns) {
      const note: string = t.notes ?? '';
      const m = note.match(ACT_TOKEN);
      if (!m) continue;
      const k = m[1] as TradeKind;
      if (kind && k !== kind) continue;
      const sym = symbolFromNote(note);
      // Substring match is fine — searching "AMZN" matches "AMZN  280121C...".
      if (needle && !note.toLowerCase().includes(needle)) continue;
      if (byId.has(t.id)) continue;
      // Buy/sell legs are TRANSFERS. In Actual a transfer's `transfer_id` holds
      // the COUNTERPART leg's id (not a shared group id), so if we've already
      // kept the counterpart, this is the mirror leg — skip it.
      const transferId: string | undefined = t.transfer_id ?? undefined;
      if (transferId && byId.has(transferId)) continue;
      byId.set(t.id, {
        id: t.id,
        date: t.date,
        symbol: sym,
        kind: k,
        detail: cleanTradeDetail(note),
        amount: normalizeTradeAmount(k, t.amount ?? 0),
        accountId: target.ownerId,
        account: nameById.get(target.ownerId) ?? target.ownerName,
      });
    }
  }

  const trades = [...byId.values()];
  trades.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return trades;
}

// ── Summary ─────────────────────────────────────────────────────────────────────

export interface AllocationSlice {
  key: string;
  marketValue: number;
  pct: number;
}

export interface PortfolioSummary {
  totalMarketValue: number;
  totalUnrealizedPnl: number;
  byAccount: AllocationSlice[];
  byAssetClass: AllocationSlice[];
  /** Accounts whose holdings wait for a look in arc; their own lists are what is summed. Absent when there are none. */
  needsCheck?: AccountToCheck[];
}

function allocate(
  rows: HoldingRow[],
  keyFn: (r: HoldingRow) => string,
  total: number,
): AllocationSlice[] {
  const map = new Map<string, number>();
  for (const r of rows) {
    map.set(keyFn(r), (map.get(keyFn(r)) ?? 0) + (r.marketValue || 0));
  }
  return [...map.entries()]
    .map(([key, marketValue]) => ({
      key,
      marketValue,
      pct: total !== 0 ? (marketValue / total) * 100 : 0,
    }))
    .sort((a, b) => b.marketValue - a.marketValue);
}

/** Total market value, total unrealized P/L, and allocation breakdowns. */
export async function getSummary(client: ActualClient): Promise<PortfolioSummary> {
  client.ensureConnected();
  const holdings = await listHoldings(client);
  const totalMarketValue = holdings.reduce((s, h) => s + (h.marketValue || 0), 0);
  const needsCheck = await holdingsToCheck(client);
  const totalUnrealizedPnl = holdings.reduce((s, h) => s + (h.unrealizedPnl || 0), 0);
  return {
    totalMarketValue,
    totalUnrealizedPnl,
    byAccount: allocate(holdings, h => h.account, totalMarketValue),
    byAssetClass: allocate(holdings, h => h.assetClass, totalMarketValue),
    ...(needsCheck.length > 0 ? { needsCheck } : {}),
  };
}

// ── Accounts ────────────────────────────────────────────────────────────────────

export interface PortfolioAccount {
  accountId: string;
  name: string;
  /** Investment kind from the #investment line: stock | crypto. */
  type: InvestmentType;
  mode: InvestmentMode;
  src: string;
  /** Total market value (cents). For detailed accounts only; 0 otherwise. */
  value: number;
  /** Two phones changed these holdings and arc can't tell the shares; `value` is the list's own. Absent otherwise. */
  needsCheck?: true;
  checkSymbols?: string[];
}

/**
 * Investment accounts with their kind (stock/crypto), tracking mode
 * (simple/detailed), data source, and total market value (for detailed
 * accounts the sum of holdings market values; simple accounts report 0).
 */
export async function getPortfolioAccounts(client: ActualClient): Promise<PortfolioAccount[]> {
  client.ensureConnected();
  const metas = await getInvestmentAccounts(client);
  const rows: PortfolioAccount[] = [];
  for (const meta of metas) {
    const value = isDetailed(meta) ? (meta.positions ?? []).reduce((s, p) => s + (p.marketValue || 0), 0) : 0;
    rows.push({
      accountId: meta.accountId,
      name: meta.accountName,
      type: meta.type,
      mode: meta.mode,
      src: meta.src ?? 'manual',
      value,
      ...(meta.unsure.length > 0 ? { needsCheck: true as const, checkSymbols: meta.unsure } : {}),
    });
  }
  return rows;
}
