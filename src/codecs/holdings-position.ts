// Ported from the arc app (budgetarc 9d1045423, for 1.0.76): types/portfolio.ts
// and the short form of utils/holdingsNote.ts, word for word. Keep in step.
/**
 * A holding as the app has it, and its short form in `#hold:v1:` and in a
 * record's `p`. Wider than operations/portfolio.ts's Position: the merge
 * (holdings-changes.ts) has to know what is valued at cost and what is a
 * prediction, though the CLI's output doesn't carry them.
 */

export type AssetClass = 'STK' | 'ETF' | 'FUND' | 'OPT' | 'CRYPTO' | 'BOND' | 'CASH';

export interface Position {
  symbol: string;
  conid?: string;
  assetClass: AssetClass;
  quantity: number;
  currency: string;
  markPrice: number;        // cents
  marketValue: number;      // cents
  costBasisPrice?: number;  // cents
  costBasisMoney?: number;  // cents
  unrealizedPnl?: number;   // cents
  prevClose?: number;       // cents
  dayPct?: number;
  name?: string;
  exchange?: string;
  // option fields (Flex only; absent for manual stocks)
  optRight?: 'C' | 'P';
  optStrike?: number;       // cents
  optExpiry?: string;       // YYYY-MM-DD
  multiplier?: number;
  /**
   * No price feed values this holding: its value is its average cost (a
   * manual account on a budget arc can't fetch prices for, F132). Its
   * markPrice is that cost, never shown as a market price.
   */
  valuedAtCost?: boolean;
  /** YYYY-MM-DD the price is from, where it isn't live: a fund that trades nowhere has the last one its manager published. */
  priceDate?: string;
  /**
   * Said by the server (1.0.75): before then arc read this listing's price in
   * this currency, not in `currency` (a dollar line on SIX taken for francs).
   * The planner goes by the last price's own currency instead, which it always
   * knows; never stored.
   */
  currencyWas?: string;
  /**
   * Budget money per unit of the listing's, on a row merged from several accounts where one is at cost: value over
   * price and quantity doesn't give it there (utils/manualTradeMath pricedLotsPricing). Never stored.
   */
  baseRate?: number;
  /**
   * No price, because the money the listing trades in can't be shown. An
   * earlier price of it was a guess, so none is carried forward, and the first
   * real one is a correction too, never the market's.
   */
  priceUnproven?: boolean;
  /** Priced, but nothing could show that the price is in `currency` (1.0.75): the holding's page says so. */
  currencyUnproven?: boolean;
  /** Cents. `markPrice` is from before a price that fell a lot in a day, and this is what it fell to (utils/splitDoubt). */
  fellTo?: number;
  /** With `fellTo`: how many were held before the fall. */
  fellHeld?: number;
  /** With `fellTo`, on a row merged from several accounts where only some still wait: their price from before. Never stored. */
  fellFrom?: number;
  /**
   * A perpetual or dated future (1.0.74: exchange futures, on-chain perps).
   * Such a position is worth its unrealised P&L: `marketValue` is that P&L
   * in budget cents, so the account adds up to its equity (collateral, a coin
   * or cash line, + P&L), NEVER the notional. `unrealizedPnl` is the same P&L
   * in the position's currency cents (native, as for every position).
   * `quantity` is the size in base units (positive; `side` gives the
   * direction) and `markPrice` the mark, cents per unit. No cost-basis fields.
   */
  perp?: PerpDetails;
  /**
   * A prediction-market position (1.0.74 wallets: Polymarket). `quantity` is
   * the shares, `markPrice` the current price per share and `marketValue`
   * what the shares are worth now (the venue's current value), in budget
   * cents; `costBasisPrice` is the average price paid.
   */
  prediction?: PredictionDetails;
}

/** What a prediction-market position is about. Shown, never a call to bet. */
export interface PredictionDetails {
  question: string;
  outcome: string;
  /** YYYY-MM-DD the market ends, where the venue says. */
  endDate?: string;
  /** open; resolved in its favour and redeemable; resolved against it. */
  state: 'open' | 'redeemable' | 'lost';
}

/** Details a perp or future carries beside its Position fields. */
export interface PerpDetails {
  side: 'long' | 'short';
  /** As the venue reports it (5 = 5x); absent when it doesn't say. */
  leverage?: number;
  /** Cents per unit, in the position's currency, like markPrice. */
  entryPrice: number;
  liquidationPrice?: number;
  marginMode?: 'cross' | 'isolated';
  /** |size| × mark, cents in the position's currency: shown, never counted. */
  notional?: number;
  /** Dated futures only: YYYY-MM-DD. Absent for perpetuals. */
  expiry?: string;
}

export interface CompactPosition {
  s: string;           // symbol
  ac: string;          // assetClass
  q: number;           // quantity
  cur: string;         // currency
  p: number;           // markPrice (cents)
  mv: number;          // marketValue (cents)
  cb?: number;         // costBasisMoney (cents)
  cbp?: number;        // costBasisPrice (cents)
  upnl?: number;       // unrealizedPnl (cents)
  pc?: number;         // prevClose (cents)
  dp?: number;         // dayPct
  n?: string;          // name
  ex?: string;         // exchange
  cid?: string;        // conid
  or?: 'C' | 'P';     // optRight
  os?: number;         // optStrike (cents)
  oe?: string;         // optExpiry (YYYY-MM-DD)
  mul?: number;        // multiplier
  vc?: 1;              // valuedAtCost
  up?: 1;              // priceUnproven
  cu?: 1;              // currencyUnproven
  ft?: number;         // fellTo (cents)
  fh?: number;         // fellHeld
  pd?: string;         // priceDate (YYYY-MM-DD)
  pp?: CompactPerp;    // perp
  pm?: CompactPrediction; // prediction
}

interface CompactPrediction {
  qn: string;          // question
  oc: string;          // outcome
  ed?: string;         // endDate (YYYY-MM-DD)
  st: 'o' | 'r' | 'l'; // state: open, redeemable, lost
}

function predictionToCompact(p: PredictionDetails): CompactPrediction {
  const c: CompactPrediction = { qn: p.question, oc: p.outcome, st: p.state === 'redeemable' ? 'r' : p.state === 'lost' ? 'l' : 'o' };
  if (p.endDate !== undefined) c.ed = p.endDate;
  return c;
}

function predictionFromCompact(c: CompactPrediction): PredictionDetails {
  const p: PredictionDetails = {
    question: typeof c.qn === 'string' ? c.qn : '',
    outcome: typeof c.oc === 'string' ? c.oc : '',
    state: c.st === 'r' ? 'redeemable' : c.st === 'l' ? 'lost' : 'open',
  };
  if (typeof c.ed === 'string') p.endDate = c.ed;
  return p;
}

interface CompactPerp {
  sd: 'L' | 'S';       // side
  lv?: number;         // leverage
  ep: number;          // entryPrice (cents)
  lp?: number;         // liquidationPrice (cents)
  mm?: 'c' | 'i';      // marginMode
  nt?: number;         // notional (cents)
  xp?: string;         // expiry (YYYY-MM-DD)
}

function perpToCompact(p: PerpDetails): CompactPerp {
  const c: CompactPerp = { sd: p.side === 'short' ? 'S' : 'L', ep: p.entryPrice };
  if (p.leverage !== undefined) c.lv = p.leverage;
  if (p.liquidationPrice !== undefined) c.lp = p.liquidationPrice;
  if (p.marginMode !== undefined) c.mm = p.marginMode === 'isolated' ? 'i' : 'c';
  if (p.notional !== undefined) c.nt = p.notional;
  if (p.expiry !== undefined) c.xp = p.expiry;
  return c;
}

function perpFromCompact(c: CompactPerp): PerpDetails {
  const p: PerpDetails = { side: c.sd === 'S' ? 'short' : 'long', entryPrice: c.ep };
  if (c.lv !== undefined) p.leverage = c.lv;
  if (c.lp !== undefined) p.liquidationPrice = c.lp;
  if (c.mm !== undefined) p.marginMode = c.mm === 'i' ? 'isolated' : 'cross';
  if (c.nt !== undefined) p.notional = c.nt;
  if (c.xp !== undefined) p.expiry = c.xp;
  return p;
}

export function toCompact(pos: Position): CompactPosition {
  const c: CompactPosition = {
    s: pos.symbol,
    ac: pos.assetClass,
    q: pos.quantity,
    cur: pos.currency,
    p: pos.markPrice,
    mv: pos.marketValue,
  };
  if (pos.costBasisMoney !== undefined) c.cb = pos.costBasisMoney;
  if (pos.costBasisPrice !== undefined) c.cbp = pos.costBasisPrice;
  if (pos.unrealizedPnl !== undefined) c.upnl = pos.unrealizedPnl;
  if (pos.prevClose !== undefined) c.pc = pos.prevClose;
  if (pos.dayPct !== undefined) c.dp = pos.dayPct;
  if (pos.name !== undefined) c.n = pos.name;
  if (pos.exchange !== undefined) c.ex = pos.exchange;
  if (pos.conid !== undefined) c.cid = pos.conid;
  if (pos.optRight !== undefined) c.or = pos.optRight;
  if (pos.optStrike !== undefined) c.os = pos.optStrike;
  if (pos.optExpiry !== undefined) c.oe = pos.optExpiry;
  if (pos.multiplier !== undefined) c.mul = pos.multiplier;
  if (pos.valuedAtCost) c.vc = 1;
  if (pos.priceUnproven) c.up = 1;
  if (pos.currencyUnproven) c.cu = 1;
  if (pos.fellTo) c.ft = pos.fellTo;
  if (pos.fellTo && pos.fellHeld) c.fh = pos.fellHeld;
  if (pos.priceDate) c.pd = pos.priceDate;
  if (pos.perp) c.pp = perpToCompact(pos.perp);
  if (pos.prediction) c.pm = predictionToCompact(pos.prediction);
  return c;
}

export function fromCompact(c: CompactPosition): Position {
  const pos: Position = {
    symbol: c.s,
    assetClass: c.ac as Position['assetClass'],
    quantity: c.q,
    currency: c.cur,
    markPrice: c.p,
    marketValue: c.mv,
  };
  if (c.cb !== undefined) pos.costBasisMoney = c.cb;
  if (c.cbp !== undefined) pos.costBasisPrice = c.cbp;
  if (c.upnl !== undefined) pos.unrealizedPnl = c.upnl;
  if (c.pc !== undefined) pos.prevClose = c.pc;
  if (c.dp !== undefined) pos.dayPct = c.dp;
  if (c.n !== undefined) pos.name = c.n;
  if (c.ex !== undefined) pos.exchange = c.ex;
  if (c.cid !== undefined) pos.conid = c.cid;
  if (c.or !== undefined) pos.optRight = c.or;
  if (c.os !== undefined) pos.optStrike = c.os;
  if (c.oe !== undefined) pos.optExpiry = c.oe;
  if (c.mul !== undefined) pos.multiplier = c.mul;
  if (c.vc === 1) pos.valuedAtCost = true;
  if (c.up === 1) pos.priceUnproven = true;
  if (c.cu === 1) pos.currencyUnproven = true;
  if (typeof c.ft === 'number' && c.ft > 0) pos.fellTo = c.ft;
  if (pos.fellTo && typeof c.fh === 'number' && c.fh > 0) pos.fellHeld = c.fh;
  if (typeof c.pd === 'string') pos.priceDate = c.pd;
  if (c.pp && typeof c.pp === 'object') pos.perp = perpFromCompact(c.pp);
  if (c.pm && typeof c.pm === 'object') pos.prediction = predictionFromCompact(c.pm);
  return pos;
}
