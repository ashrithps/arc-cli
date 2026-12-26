import type { ActualClient } from '../client.js';
import { AmbiguousRefError, pickOne } from '../utils/resolve-ref.js';
import type { SafeWriter } from '../safe-writer.js';
import type { Account } from '../types.js';
import { validateId, validateName } from '../utils/validation.js';
import { readTypedAccounts } from './account-kinds.js';
import { getAccountFxMap } from './fx.js';

/**
 * Compute an account's balance by summing all its non-child transactions.
 * Splits have parent transactions whose amount equals the total; we skip
 * children (is_child) to avoid double-counting.
 *
 * @actual-app/api's getAccounts() returns accounts WITHOUT a balance
 * field; there is no balance_current or similar on the raw Actual record.
 * Balances must be computed from the transaction ledger.
 */
async function computeAccountBalance(client: ActualClient, accountId: string): Promise<number> {
  try {
    const txns = await client.api.getTransactions(accountId);
    let balance = 0;
    for (const t of txns) {
      if (!t.is_child) balance += t.amount ?? 0;
    }
    return balance;
  } catch {
    return 0;
  }
}

export async function listAccounts(client: ActualClient): Promise<Array<Account & {
  balance: number;
  currency?: string;
  fxRate?: number;
  nativeBalance?: number;
}>> {
  client.ensureConnected();
  const accounts = await client.api.getAccounts();
  // Compute balances in parallel — each getTransactions call is a SQLite
  // read, so parallelism is cheap and keeps the MCP tool latency low.
  const [balances, fxMap] = await Promise.all([
    Promise.all(accounts.map((a: Account) => computeAccountBalance(client, a.id))),
    getAccountFxMap(client),
  ]);
  return accounts.map((a: Account, i: number) => {
    const baseBalance = balances[i];
    const fx = fxMap[a.id];
    if (!fx) return { ...a, balance: baseBalance };
    // Recover the native-currency balance by dividing the stored base
    // amount by the FX rate. This is approximate because every individual
    // transaction was rounded to the nearest base-currency cent before
    // storage, but it's accurate enough for "show me my account balance
    // in INR/EUR/etc" use cases. Always trust `balance` (base cents) when
    // doing math; `nativeBalance` is for display.
    return {
      ...a,
      balance: baseBalance,
      currency: fx.currency,
      fxRate: fx.rate,
      nativeBalance: Math.round(baseBalance / fx.rate),
    };
  });
}

export async function getAccountBalance(client: ActualClient, accountId: string): Promise<number> {
  client.ensureConnected();
  validateId(accountId);
  const accounts = await client.api.getAccounts();
  const account = accounts.find((a: any) => a.id === accountId);
  if (!account) throw new Error(`Account not found: ${accountId}`);
  return computeAccountBalance(client, account.id);
}

export interface CreatedAccount {
  id: string;
  /** The account was made but its type wasn't stored: what to tell the person. */
  warning?: string;
}

const inShell = (word: string) => (/^[\w-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);
const howToSetType = (id: string, type: string) =>
  `Set it with \`arc accounts update --id ${id} --type ${inShell(type)}\` (over MCP: arc_accounts_update).`;

/**
 * Makes an account and stores its type. Actual's createAccount drops the type,
 * so it is written straight after, in the same write.
 *
 * A type that couldn't be stored is a warning, not an error: the account is
 * there, and whoever saw an error would run the command again and get two. For
 * the same reason a run with a type refuses a name that such an unfinished run
 * may have left behind.
 */
export async function createAccount(
  client: ActualClient,
  writer: SafeWriter,
  name: string,
  type?: string,
  offbudget?: boolean,
  initialBalance?: number
): Promise<CreatedAccount> {
  validateName(name);
  const wanted = type?.trim() || null;

  const account: any = { name };
  if (offbudget != null) account.offbudget = offbudget;

  let id: string | undefined;
  let warning: string | undefined;
  const result = await writer.write(`Create account: ${name}`, async () => {
    // Inside the write, so after its sync: an earlier run may be on the server.
    if (wanted) await refuseSecondRun(client, name, wanted);
    id = (await client.api.createAccount(account, initialBalance ?? 0)) as string;
    if (!wanted) return;
    try {
      await client.api.updateAccount(id, { type: wanted } as any);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      warning = `The account "${name}" was created (${id}), but its type was not stored: ${why}. ` +
        `Don't create it again. ${howToSetType(id, wanted)}`;
    }
  });

  if (!result.success) {
    if (!id) throw new Error(result.error);
    // Made here, then the sync failed.
    throw new Error(
      `The account "${name}" was created on this computer (${id}), but it may not have reached the server: ${result.error}. ` +
        `Look for it with \`arc accounts list\` before creating it again.${warning ? ` Its type was not stored either. ${howToSetType(id, wanted!)}` : ''}`
    );
  }
  return warning ? { id: id!, warning } : { id: id! };
}

async function refuseSecondRun(client: ActualClient, name: string, type: string): Promise<void> {
  const same = (await readTypedAccounts(client)).find((a) =>
    !a.closed && a.name.trim() === name.trim() && (!a.type || a.type.toLowerCase() === type.toLowerCase()));
  if (!same) return;
  throw new Error(
    `There is already an account called "${name}" (${same.id})${same.type ? ` with the type ${same.type}` : ', and it has no type'}. Nothing was created. ` +
      `${same.type ? '' : `${howToSetType(same.id, type)} `}For a second account, give it another name.`
  );
}

export async function updateAccount(
  client: ActualClient,
  writer: SafeWriter,
  id: string,
  fields: Partial<Account>
): Promise<void> {
  validateId(id);

  const result = await writer.write(
    `Update account: ${id}`,
    () => client.api.updateAccount(id, fields)
  );

  if (!result.success) throw new Error(result.error);
}

export async function closeAccount(
  client: ActualClient,
  writer: SafeWriter,
  id: string,
  transferAccountId?: string,
  transferCategoryId?: string
): Promise<void> {
  validateId(id);

  const result = await writer.write(
    `Close account: ${id}`,
    () => client.api.closeAccount(id, transferAccountId, transferCategoryId)
  );

  if (!result.success) throw new Error(result.error);
}

export async function reopenAccount(
  client: ActualClient,
  writer: SafeWriter,
  id: string
): Promise<void> {
  validateId(id);

  const result = await writer.write(
    `Reopen account: ${id}`,
    () => client.api.reopenAccount(id)
  );

  if (!result.success) throw new Error(result.error);
}

export async function deleteAccount(
  client: ActualClient,
  writer: SafeWriter,
  id: string
): Promise<void> {
  validateId(id);

  const result = await writer.write(
    `Delete account: ${id}`,
    () => client.api.deleteAccount(id)
  );

  if (!result.success) throw new Error(result.error);
}

export async function findAccountByName(client: ActualClient, name: string): Promise<Account | undefined> {
  client.ensureConnected();
  const accounts = await client.api.getAccounts();
  const lower = name.toLowerCase();
  return accounts.find((a: any) => a.name.toLowerCase() === lower);
}

/** Several accounts answer to one reference: refused, with their ids (src/utils/resolve-ref.ts). */
export class AmbiguousAccountError extends AmbiguousRefError {
  constructor(ref: string, matches: Array<{ id: string; name: string; closed?: boolean | number | null; offbudget?: boolean | number | null }>) {
    super('account', ref, matches.map(describeAccount));
    this.message = this.message.replace(/\.$/, ', e.g. --account <id>.');
    this.name = 'AmbiguousAccountError';
  }
}

function describeAccount(a: { id: string; name: string; closed?: boolean | number | null; offbudget?: boolean | number | null }): string {
  return `${a.name} (id ${a.id}${a.closed ? ', closed' : ''}${a.offbudget ? ', off budget' : ''})`;
}

/** The one account a reference names: id, else exact name, else part of a name; more than one is refused. */
export function pickAccount<A extends { id: string; name: string }>(accounts: readonly A[], nameOrId: string): A {
  return pickOne(accounts, nameOrId, {
    kind: 'account',
    nameOf: (a) => a.name,
    ambiguous: (matches) => new AmbiguousAccountError(nameOrId, matches),
    notFound: () => new Error(`Account not found: "${nameOrId}". Available: ${accounts.map((a) => a.name).join(', ')}`),
  });
}

export async function resolveAccountId(client: ActualClient, nameOrId: string): Promise<string> {
  const accounts = (await client.api.getAccounts()) as Array<{ id: string; name: string }>;
  return pickAccount(accounts, nameOrId).id;
}
