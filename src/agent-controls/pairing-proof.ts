/**
 * Pairing version 2: how this computer and the phone recognise each other by
 * the secret in the pairing command, so arc's server can't stand in for either.
 *
 * The rules are docs/agent-controls/agent-pairing-v2.md; arcreactor and
 * budgetarc follow the same document, and `tests/agent-pairing-v2.test.ts` pins
 * every byte to the shared example.
 *
 * The secret is never sent, stored or printed, and no error here repeats it or
 * anything out of a box.
 */
import { createHmac, ECDH, hkdfSync, timingSafeEqual } from 'node:crypto';
import { canonicalJson, fromBase64Url, sha256Hex, toBase64Url } from './canonical.js';
import { openJson, type P256KeyPair } from './seal.js';

const RUN_IT_AGAIN = 'Run the whole command from arc again.';

/** The other side could not show that it knows the secret. */
export class PairingProofError extends Error {
  constructor(what: string) {
    super(`${what}, so this computer was not connected and nothing was saved. ${RUN_IT_AGAIN}`);
    this.name = 'PairingProofError';
  }
}

export interface SealKey { keyId: string; publicKey: string }

export interface PairingKeys {
  /** Signs what the computer says to the phone. */
  computer: Uint8Array;
  /** Signs what the phone says to the computer. */
  phone: Uint8Array;
}

/** `secret` is the 32 lowercase hex characters from the command. */
export function pairingKeys(secret: string, pairTokenHash: string): PairingKeys {
  const ikm = Buffer.from(secret, 'hex');
  const salt = Buffer.from(pairTokenHash, 'utf8');
  const derive = (side: string) =>
    new Uint8Array(hkdfSync('sha256', ikm, salt, Buffer.from(`arc-pair-v2 ${side}`, 'utf8'), 32));
  const keys = { computer: derive('computer'), phone: derive('phone') };
  ikm.fill(0);
  return keys;
}

export function computerMessage(f: { pairTokenHash: string; computerKey: string }): string {
  return canonicalJson({ v: 2, from: 'computer', pairTokenHash: f.pairTokenHash, computerKey: f.computerKey });
}

export function phoneMessage(f: {
  pairTokenHash: string; connectionId: string; computerKey: string; sealKey: unknown; payload: unknown;
}): string {
  return canonicalJson({
    v: 2, from: 'phone', pairTokenHash: f.pairTokenHash, connectionId: f.connectionId,
    computerKey: f.computerKey, sealKey: f.sealKey, payload: f.payload,
  });
}

export function proofOf(key: Uint8Array, message: string): string {
  return toBase64Url(createHmac('sha256', key).update(message, 'utf8').digest());
}

/** Compares the 32 bytes in constant time. Anything that isn't 32 bytes is a no. */
export function sameProof(expected: string, given: unknown): boolean {
  if (typeof given !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(given)) return false;
  const a = fromBase64Url(expected);
  const b = fromBase64Url(given);
  return a.length === 32 && b.length === 32 && timingSafeEqual(a, b);
}

/**
 * Open the box the phone made and check that the phone made it. Returns what is
 * in it only when the proof is right; throws `PairingProofError` otherwise.
 */
export function openPairingBox(f: {
  phoneKey: Uint8Array; pairTokenHash: string; connectionId: string; keys: P256KeyPair; sealed: unknown;
}): { payload: Record<string, unknown>; sealKey: SealKey } {
  const notThePhone = () => new PairingProofError('arc could not check that the answer came from your phone');
  let opened: unknown;
  try {
    opened = openJson(f.keys.secret, `bootstrap:${f.connectionId}`, f.sealed as string);
  } catch {
    // Its own error could quote what was in the box.
    throw notThePhone();
  }
  if (!opened || typeof opened !== 'object' || Array.isArray(opened)) throw notThePhone();

  const { sealKey, proof, ...payload } = opened as Record<string, unknown>;
  const expected = proofOf(f.phoneKey, phoneMessage({
    pairTokenHash: f.pairTokenHash, connectionId: f.connectionId, computerKey: toBase64Url(f.keys.publicKey), sealKey, payload,
  }));
  // A box can be signed and still have no usable seal key; without one arc would fall back to the server's.
  if (!sameProof(expected, proof) || !isSealKey(sealKey)) throw notThePhone();
  return { payload, sealKey: { keyId: sealKey.keyId, publicKey: sealKey.publicKey } };
}

function isSealKey(value: unknown): value is SealKey {
  const key = value as SealKey | null | undefined;
  if (typeof key?.keyId !== 'string' || !key.keyId || typeof key.publicKey !== 'string') return false;
  try {
    const raw = fromBase64Url(key.publicKey);
    if (raw.length !== 65) return false;
    ECDH.convertKey(raw, 'prime256v1'); // throws for a point off the curve
    return true;
  } catch {
    return false;
  }
}

/** One pairing's use of the secret, from the command line to `forget()`. */
export interface PairingProofs {
  /** What the claim carries so the phone can recognise this computer's key. */
  claimProof(computerKey: string): string;
  open(f: { connectionId: string; keys: P256KeyPair; sealed: unknown }): { payload: Record<string, unknown>; sealKey: SealKey };
  forget(): void;
}

/**
 * Take `--secret` out of the flags and argv, so nothing later can pass it on.
 * Null without the flag; a secret that isn't whole is refused here, before
 * anything is sent.
 */
export function takePairingSecret(flags: Record<string, string>, token: string): PairingProofs | null {
  if (!Object.hasOwn(flags, 'secret')) return null;
  const secret = flags.secret;
  delete flags.secret;
  for (let i = process.argv.length - 1; i > 1; i--) {
    if (process.argv[i] === secret || process.argv[i].startsWith('--secret=')) process.argv.splice(i, 1);
  }
  if (!/^[0-9a-f]{32}$/.test(secret)) {
    throw new Error('That command isn\'t complete: the part after --secret was cut or changed. Nothing was sent. Copy the whole command from arc and run it again.');
  }

  const pairTokenHash = sha256Hex(token);
  const keys = pairingKeys(secret, pairTokenHash);
  return {
    claimProof: computerKey => proofOf(keys.computer, computerMessage({ pairTokenHash, computerKey })),
    open: f => openPairingBox({ ...f, phoneKey: keys.phone, pairTokenHash }),
    forget: () => { keys.computer.fill(0); keys.phone.fill(0); },
  };
}
