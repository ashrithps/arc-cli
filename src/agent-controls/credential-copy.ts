/**
 * What arc says when this machine's key can't be used, everywhere it says it:
 * the gate, `arc auth status`, `arc auth pair`, permissions, the MCP error and
 * the config loader. Each line tells the person what to do next.
 */
export type CredentialProblem = 'missing' | 'locked';

/** What fixes each problem, for agents reading the MCP / JSON error. */
export type CredentialFix = 'pair_again' | 'unlock_keychain';

export const CREDENTIAL_MESSAGE: Record<CredentialProblem, string> = {
  missing:
    "This computer's arc key is missing from the keychain. " +
    'Pair it again: in the arc app, Settings › AI agents › Connect a machine.',
  locked:
    "The keychain is locked, so arc can't read its key. Unlock it, or run arc from a normal terminal window.",
};

export const CREDENTIAL_FIX: Record<CredentialProblem, CredentialFix> = {
  missing: 'pair_again',
  locked: 'unlock_keychain',
};

/** `arc auth status`, when agent.json says paired but the key doesn't read. */
export const STATUS_LINE: Record<CredentialProblem, string> = {
  missing: 'Paired, but its key is missing. Pair again from the arc app.',
  locked: CREDENTIAL_MESSAGE.locked,
};

/** `arc auth pair`, before it replaces a pairing whose key is gone. */
export const REPLACING_LINE = "This computer's old arc key is gone, so this replaces its pairing.";

/**
 * The config loader, when the Actual server password itself is gone from the
 * keychain. A working pairing refuses to pair again, so it says to unpair first.
 */
export function serverPasswordMissing(agentKeyWorks: boolean): string {
  return "arc's server password is missing from the keychain. " +
    (agentKeyWorks
      ? 'Run `arc auth unpair`, then pair this computer again from the arc app, or set ACTUAL_PASSWORD.'
      : 'Pair this computer again: in the arc app, Settings › AI agents › Connect a machine. Or set ACTUAL_PASSWORD.');
}
