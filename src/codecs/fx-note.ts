// Ported from the arc app (budgetarc utils/fxNote.ts readFxNote, 1.0.55): the
// FX prefixes at the front of a row's note, e.g.
//
//   "AED 18.26 (FX rate: 0.27248) • lunch"
//   "AED 188.15 (FX rate: 0.27248) • €47.10 EUR (FX rate: 1.0885) • lunch"
//
// The one reader for every CLI path (debt cycles, duplicate detection), so the
// CLI and the app read the same figure from the same note.

export interface FxPrefix {
  /** ISO code, from the prefix's own text; null when it names none (very old notes). */
  currency: string | null;
  /** The amount in `currency`, always positive (the sign is the stored amount's). */
  amount: number;
  /** Budget currency per one unit of `currency`. */
  rate: number;
  /** The prefix as written, e.g. "€47.10 EUR" or "AED 18.26". */
  label: string;
}

// One prefix at the start of the remaining text, with the "•" that joins it on.
const LEADING_PREFIX = /^\s*([^•()]*?\S)\s*\(FX [Rr]ate:\s*([0-9.]+)\)\s*(?:•\s*)?/;
// arc's own markers a capture path once wrote in front of the prefixes
// ("[needs review] • ₹1,240.50 INR (FX rate: 0.0118)"): read past, kept as note text.
const LEADING_MARKERS = /^(?:\s*\[(?:needs review|possible duplicate)\]\s*(?:•\s*)?)+/;

// The money a label ends with: "₹2,500.00 INR", "AED 3,000.00", "HYP32.00",
// "-99999.99 INR". Only that trailing token is read. Every digit of the label
// used to be: a note like "Reclass from … txn <uuid> | Source payee … | ₹99.99
// INR (FX rate: …)" read the uuid's digits into the amount.
const LABEL_MONEY = /(?:\b([A-Z]{3}))?[^\d\s]*\s*-?\s*(\d[\d,]*(?:\.\d+)?)\s*([A-Z]{3})?\s*$/;

export function parseFxLabel(label: string): { currency: string | null; amount: number } | null {
  const m = label.match(LABEL_MONEY);
  if (!m) return null;
  const amount = parseFloat(m[2].replace(/,/g, ''));
  if (!Number.isFinite(amount)) return null;
  return { currency: m[3] ?? m[1] ?? null, amount: Math.abs(amount) };
}

/**
 * The note's FX prefixes, in order, and what is left: the person's own note.
 * At most two prefixes are read, the most arc ever writes.
 */
export function readFxNote(note: string | null | undefined): { prefixes: FxPrefix[]; rest: string } {
  const text = note ?? '';
  const lead = text.match(LEADING_MARKERS)?.[0] ?? '';
  let rest = text.slice(lead.length);
  const prefixes: FxPrefix[] = [];
  while (prefixes.length < 2) {
    const m = rest.match(LEADING_PREFIX);
    if (!m) break;
    const parsed = parseFxLabel(m[1]);
    const rate = parseFloat(m[2]);
    if (!parsed || !Number.isFinite(rate)) break;
    prefixes.push({ ...parsed, rate, label: m[1].trim() });
    rest = rest.slice(m[0].length);
  }
  if (prefixes.length === 0) return { prefixes, rest: text };
  if (!lead) return { prefixes, rest };
  // The markers stay the person's note's (and come after the prefixes on the next save).
  const kept = lead.trim().replace(/\s*•\s*$/, '');
  return { prefixes, rest: rest.trim() ? `${kept} • ${rest}` : kept };
}
