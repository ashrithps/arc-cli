/**
 * What kind of account each one is, as the arc app says it: a debt tag first,
 * then the type chosen in arc, then the name (codecs/debt-accounts.ts).
 *
 * Actual's API leaves an account's `type` out of getAccounts(), and its query
 * schema doesn't know the column, so the type is read from the budget file
 * itself. Without it a card called "Platinum" that somebody set to Credit Card
 * would be a current account here and a card on the phone.
 */
import type { ActualClient } from '../client.js';
import { accountKindWithTag, nonDebtAccountIdsFrom, type AccountTypeKey } from '../codecs/debt-accounts.js';
import { parseDebtNote } from '../codecs/debt-tag.js';
import { accountNoteId, readAllNotes } from './notes.js';

export interface TypedAccount {
  id: string;
  name: string;
  /** As stored: null when Actual gives none. "checking" is also arc's word for "not said". */
  type: string | null;
  offbudget: boolean;
  closed: boolean;
}

/** The stored type per account. Empty when the budget file can't be asked: then the tag and the name decide. */
async function storedTypes(client: ActualClient): Promise<Map<string, string>> {
  try {
    const rows = (await client.internals.db.all('SELECT id, type FROM accounts WHERE type IS NOT NULL', [])) as Array<{ id: string; type: string }>;
    return new Map(rows.map((r) => [r.id, r.type]));
  } catch {
    return new Map();
  }
}

/** Every account with its stored type. */
export async function readTypedAccounts(client: ActualClient): Promise<TypedAccount[]> {
  client.ensureConnected();
  const [accounts, types] = await Promise.all([client.api.getAccounts() as Promise<any[]>, storedTypes(client)]);
  return accounts.map((a) => ({
    id: a.id,
    name: a.name,
    type: types.get(a.id) ?? a.type ?? null,
    offbudget: !!a.offbudget,
    closed: !!a.closed,
  }));
}

/** The kind of every account, its debt tag read first. */
export async function readAccountKinds(client: ActualClient): Promise<Map<string, AccountTypeKey>> {
  const [accounts, notes] = await Promise.all([readTypedAccounts(client), readAllNotes(client)]);
  const noteById = new Map(notes.map((n) => [n.id, n.note]));
  const notDebt = nonDebtAccountIdsFrom(notes);
  return new Map(accounts.map((a) => [
    a.id,
    accountKindWithTag(a, parseDebtNote(noteById.get(accountNoteId(a.id)) ?? null)?.kind, notDebt),
  ]));
}
