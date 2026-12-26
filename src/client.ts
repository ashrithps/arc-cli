// First import, before anything can load @actual-app/api: see src/net/server-headers.ts.
import './net/install-server-headers.js';
import './utils/actual-console.js';
import * as actualApi from '@actual-app/api';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'node:readline';
import { getArcDataDir } from './runtime-paths.js';
import { setServerHeaders } from './net/server-headers.js';
import { loadRuntimeConfig } from './config-store.js';
import {
  getBudgetPassword,
  persistBudgetCatalog,
  persistSelectedBudget,
  saveBudgetPassword,
} from './credential-store.js';
import type { ActualConfig, BudgetContext, BudgetFile, SessionState, SwitchBudgetOptions } from './types.js';
import { closeSessionsDir, makePrivateDir } from './utils/private-files.js';

/**
 * `@actual-app/api`'s published typings declare `getTransactions(accountId,
 * startDate, endDate)` with all three arguments required. The implementation
 * disagrees: `api/transactions-get` assembles its filter with
 * `[accountId && ..., startDate && ..., endDate && ...].filter(Boolean)`, so
 * omitting the dates simply omits the date constraints and returns the whole
 * account history.
 *
 * Correcting the signature in one place beats the alternatives — passing
 * sentinel dates would change behaviour, and `as any` at each of the sixteen
 * call sites would throw away type-checking on the rest of the surface.
 */
type ActualApiModule = Omit<typeof actualApi, 'getTransactions'> & {
  getTransactions(
    accountId: string,
    startDate?: string,
    endDate?: string
  ): ReturnType<typeof actualApi.getTransactions>;
};

/**
 * Errors worth another attempt.
 *
 * Bias towards retrying: a needless retry costs a few seconds, while
 * failing to retry a transient error breaks the command outright. Arc's
 * managed servers run on Cloud Run and scale to zero, so the first request
 * after an idle period routinely hits a cold start — the connection is
 * refused, times out, or is reset part-way through the budget download.
 *
 * Two patterns here were previously wrong and account for most of the hard
 * failures seen in the field:
 *   - `/internal$/i` was anchored, but Actual's message is
 *     "…reason: internal, fileId: <uuid>", so it never matched.
 *   - undici reports a connection dropped mid-transfer as `terminated`,
 *     which matched nothing at all.
 */
const TRANSIENT_ERROR_PATTERNS = [
  /fetch failed/i,
  /download-failure/i,
  /could not get remote files/i,
  /network/i,
  /timed?\s*out/i,
  /econnreset/i,
  /econnrefused/i,
  /econnaborted/i,
  /etimedout/i,
  /ehostunreach/i,
  /enetunreach/i,
  /enotfound/i,
  /eai_again/i,
  /epipe/i,
  /socket hang up/i,
  /other side closed/i,
  /\bterminated\b/i,
  /\baborted\b/i,
  /reason:\s*internal/i,
  /\b(?:429|502|503|504)\b/,
  /service unavailable/i,
  /bad gateway/i,
  /gateway time-?out/i,
];

/**
 * True when an Actual/network error is worth retrying. Exported so the
 * classification can be tested directly — it is the difference between a
 * cold-starting server being a two-second pause and a hard failure.
 */
export function isTransientActualErrorMessage(message: string): boolean {
  return TRANSIENT_ERROR_PATTERNS.some(pattern => pattern.test(message));
}

type ActualLib = Awaited<ReturnType<typeof actualApi.init>>;

export class ActualClient {
  private config: ActualConfig;
  private state: SessionState;
  private sessionDataDir: string | null = null;
  /**
   * The handle `actualApi.init()` returns. It carries `send()`, the typed
   * gateway to Actual's server handlers, which is the only supported way to
   * write the `notes` table (`notes-save`). The module-level `internal`
   * export reaches the same object but is marked @deprecated in the typings.
   */
  private lib: ActualLib | null = null;
  private localBudgetId: string | null = null;
  private budgetContext: BudgetContext | null = null;
  private pendingBudgetPassword?: string;
  private explicitBudgetPassword?: string;

  constructor(config: ActualConfig) {
    this.config = config;
    // Before the first request (the wake probe included): a server behind a
    // reverse proxy refuses everything without them.
    setServerHeaders(config.serverURL, config.customHeaders);
    this.pendingBudgetPassword = config.encryptionPassword;
    this.explicitBudgetPassword = config.explicitEncryptionPassword;
    this.state = {
      connected: false,
      backedUp: false,
      synced: false,
      budgetId: null,
      configuredAt: null,
    };
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): ActualClient {
    const runtime = loadRuntimeConfig(env);
    const serverURL = runtime.apiUrl;
    const password = runtime.apiKey;
    const budgetSyncId = runtime.defaultSyncId;
    const explicitEncryptionPassword = env.ACTUAL_ENCRYPTION_PASSWORD;
    const encryptionPassword = budgetSyncId
      ? runtime.budgets?.[budgetSyncId]?.encryptionPassword ?? runtime.encryptionPassword
      : runtime.encryptionPassword;
    const dataDir = env.ACTUAL_DATA_DIR || getArcDataDir(env);

    if (!serverURL) throw new Error('ACTUAL_SERVER_URL is required in .env');
    if (!password) throw new Error('ACTUAL_PASSWORD is required in .env');

    return new ActualClient({
      serverURL,
      password,
      budgetSyncId,
      encryptionPassword,
      explicitEncryptionPassword,
      dataDir,
      customHeaders: runtime.customHeaders,
    });
  }

  private initialized = false;

  private getEnvInt(name: string, fallback: number): number {
    const raw = process.env[name];
    if (!raw) return fallback;
    const value = Number.parseInt(raw, 10);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  private get connectAttempts(): number {
    return this.getEnvInt('ARCTUAL_CONNECT_RETRIES', 5);
  }

  private get syncAttempts(): number {
    return this.getEnvInt('ARCTUAL_SYNC_RETRIES', 5);
  }

  private get retryBaseDelayMs(): number {
    return this.getEnvInt('ARCTUAL_RETRY_BASE_DELAY_MS', 1500);
  }

  private getBaseDataDir(): string {
    return path.resolve(this.config.dataDir);
  }

  private ensureBaseDataDir(): void {
    makePrivateDir(this.getBaseDataDir());
  }

  private ensureSessionDataDir(): string {
    if (this.sessionDataDir) return this.sessionDataDir;

    this.ensureBaseDataDir();
    const sessionsDir = path.join(this.getBaseDataDir(), 'sessions');
    makePrivateDir(sessionsDir);
    closeSessionsDir(sessionsDir);

    const sessionId = `${Date.now()}-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
    this.sessionDataDir = path.join(sessionsDir, sessionId);
    makePrivateDir(this.sessionDataDir);
    return this.sessionDataDir;
  }

  private async resetSession(): Promise<void> {
    try {
      await actualApi.shutdown();
    } catch {
      // Best effort shutdown before discarding the session cache
    }

    if (this.sessionDataDir && fs.existsSync(this.sessionDataDir)) {
      fs.rmSync(this.sessionDataDir, { recursive: true, force: true });
    }

    this.initialized = false;
    this.lib = null;
    this.state.connected = false;
    this.state.synced = false;
    this.sessionDataDir = null;
    this.localBudgetId = null;
  }

  private async resolveLocalBudgetId(syncId: string): Promise<string | null> {
    const budgets = await this.listBudgets();
    const local = budgets.find((budget: any) =>
      budget.id &&
      (budget.id === syncId || budget.groupId === syncId || budget.cloudFileId === syncId)
    );
    return local?.id || null;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  private formatError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private isTransientActualError(error: unknown): boolean {
    return isTransientActualErrorMessage(this.formatError(error));
  }

  private async retry<T>(
    label: string,
    fn: () => Promise<T>,
    options: {
      attempts?: number;
      baseDelayMs?: number;
      shouldRetry?: (error: unknown, attempt: number) => boolean;
      beforeRetry?: (error: unknown, attempt: number) => Promise<void> | void;
    } = {}
  ): Promise<T> {
    const {
      attempts = 3,
      baseDelayMs = 500,
      shouldRetry = () => true,
      beforeRetry,
    } = options;
    let lastError: unknown;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        if (attempt === attempts || !shouldRetry(error, attempt)) break;
        // Retries can add up to a minute across the nested connect/download
        // loops. Say what is happening rather than appearing to hang.
        console.error(
          `[Client] ${label} attempt ${attempt}/${attempts} failed ` +
          `(${this.formatError(error).slice(0, 80)}) — retrying…`
        );
        await beforeRetry?.(error, attempt);
        await this.sleep(baseDelayMs * attempt);
      }
    }

    throw new Error(`${label} failed after ${attempts} attempts: ${this.formatError(lastError)}`);
  }

  /**
   * Poll the server's `/health` endpoint until it answers.
   *
   * Arc's managed servers run on Cloud Run with `minScale: 0`, so the first
   * request after an idle period pays a cold start. Absorbing that with a
   * cheap unauthenticated probe is much better than letting the multi-megabyte
   * budget download be the request that eats it: a download interrupted
   * mid-flight is a reset connection and a retry of the whole transfer,
   * whereas this costs a few hundred bytes.
   *
   * Never throws. A server that cannot be probed still gets the normal
   * connect path and its error reporting — this is an optimisation, not a
   * gate, and it must not become a new way for `arc` to fail.
   */
  async waitForServer(options: {
    timeoutMs?: number;
    perAttemptMs?: number;
    onProgress?: (info: { attempt: number; elapsedMs: number }) => void;
  } = {}): Promise<{ ready: boolean; elapsedMs: number; attempts: number; wasCold: boolean }> {
    const timeoutMs = options.timeoutMs ?? this.getEnvInt('ARC_WAKE_TIMEOUT_MS', 90_000);
    const perAttemptMs = options.perAttemptMs ?? 10_000;
    const started = Date.now();
    const url = `${this.config.serverURL.replace(/\/+$/, '')}/health`;

    let attempt = 0;
    while (Date.now() - started < timeoutMs) {
      attempt++;
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(perAttemptMs),
          headers: { 'accept-encoding': 'identity' },
        });
        if (res.ok) {
          const elapsedMs = Date.now() - started;
          return { ready: true, elapsedMs, attempts: attempt, wasCold: attempt > 1 || elapsedMs > 1500 };
        }
      } catch {
        // Connection refused / reset / timed out — the instance is still
        // starting. Fall through and try again.
      }

      options.onProgress?.({ attempt, elapsedMs: Date.now() - started });
      // Cold starts resolve in seconds, so poll steadily rather than backing
      // off aggressively and sitting idle after the server is already up.
      await this.sleep(Math.min(1000 * attempt, 3000));
    }

    return { ready: false, elapsedMs: Date.now() - started, attempts: attempt, wasCold: true };
  }

  private async downloadAndLoadBudget(): Promise<void> {
    const downloadOpts: any = { password: this.config.encryptionPassword };
    await this.retry(
      'Budget download',
      () => actualApi.downloadBudget(this.config.budgetSyncId!, downloadOpts),
      {
        attempts: 4,
        baseDelayMs: this.retryBaseDelayMs,
        shouldRetry: error => this.isTransientActualError(error),
      }
    );

    this.localBudgetId = await this.resolveLocalBudgetId(this.config.budgetSyncId!);
    if (this.localBudgetId) {
      await actualApi.loadBudget(this.localBudgetId);
    }
  }

  private async restoreConnectedSession(): Promise<void> {
    await this.resetSession();
    await this.init();
    await this.downloadAndLoadBudget();
    this.state.connected = true;
    this.state.budgetId = this.config.budgetSyncId!;
    this.state.configuredAt ??= new Date();
  }

  private async syncWithRecovery(
    label: string,
    options: {
      attempts?: number;
      rebuildSessionOnRetry?: boolean;
      allowFailure?: boolean;
    } = {}
  ): Promise<void> {
    const {
      attempts = 4,
      rebuildSessionOnRetry = false,
      allowFailure = false,
    } = options;

    try {
      await this.retry(
        label,
        () => actualApi.sync(),
        {
          attempts,
          baseDelayMs: this.retryBaseDelayMs,
          shouldRetry: error => this.isTransientActualError(error),
          beforeRetry: async () => {
            if (rebuildSessionOnRetry) {
              await this.restoreConnectedSession();
            }
          },
        }
      );
      this.state.synced = true;
    } catch (error) {
      this.state.synced = false;
      if (!allowFailure) {
        throw error;
      }
    }
  }

  /**
   * Initialize the API connection (auth only, no budget loaded).
   */
  async init(): Promise<void> {
    if (this.initialized) return;
    const sessionDataDir = this.ensureSessionDataDir();
    this.lib = await actualApi.init({
      serverURL: this.config.serverURL,
      password: this.config.password,
      dataDir: sessionDataDir,
    });
    this.initialized = true;
  }

  /**
   * List all available budget files on the server.
   */
  async listBudgets(): Promise<BudgetFile[]> {
    return await (actualApi as any).getBudgets();
  }

  /**
   * Select a budget by sync ID or by index from the list.
   */
  selectBudget(budgetRef: string): void {
    this.config.budgetSyncId = budgetRef;
    this.budgetContext = null;
    this.pendingBudgetPassword = undefined;
  }

  setEncryptionPassword(password?: string): void {
    this.config.encryptionPassword = password;
    this.pendingBudgetPassword = password;
  }

  private async resolveBudgetReference(ref: string): Promise<BudgetFile | null> {
    const budgets = await this.listBudgets();
    return budgets.find((budget: any) =>
      budget.groupId === ref ||
      budget.cloudFileId === ref ||
      budget.id === ref ||
      budget.name === ref
    ) || null;
  }

  async resolveBudgetContext(ref?: string): Promise<BudgetContext | null> {
    const requestedRef = ref || this.config.budgetSyncId;
    if (!requestedRef) return null;
    const matched = await this.resolveBudgetReference(requestedRef);
    if (!matched) {
      throw new Error(`Budget not found: ${requestedRef}`);
    }
    return {
      requestedRef,
      resolvedRef: matched.groupId,
      name: matched.name,
      groupId: matched.groupId,
      cloudFileId: matched.cloudFileId,
      localId: matched.id,
    };
  }

  private async normalizeBudgetSelection(): Promise<void> {
    if (!this.config.budgetSyncId) return;
    const context = await this.resolveBudgetContext(this.config.budgetSyncId);
    if (!context) return;
    this.budgetContext = context;
    this.config.budgetSyncId = context.groupId;
  }

  private applySelectedBudgetPassword(env: NodeJS.ProcessEnv = process.env): void {
    const selectedSyncId = this.budgetContext?.groupId ?? this.config.budgetSyncId;
    if (!selectedSyncId) {
      this.config.encryptionPassword = this.pendingBudgetPassword;
      return;
    }

    const storedPassword = getBudgetPassword(selectedSyncId, env);
    this.config.encryptionPassword =
      storedPassword ?? this.pendingBudgetPassword ?? this.explicitBudgetPassword;
    this.pendingBudgetPassword = undefined;
  }

  /**
   * Connect to a specific budget. If no budgetSyncId is set,
   * lists available budgets and picks the first (or only) one.
   */
  async connect(env: NodeJS.ProcessEnv = process.env): Promise<void> {
    if (this.state.connected) return;

    await this.init();

    // If no budget specified, auto-select
    if (!this.config.budgetSyncId) {
      const budgets = await this.listBudgets();

      if (budgets.length === 0) {
        throw new Error('No budget files found on this server.');
      }

      if (budgets.length === 1) {
        this.config.budgetSyncId = budgets[0].groupId;
        this.budgetContext = {
          requestedRef: budgets[0].groupId,
          resolvedRef: budgets[0].groupId,
          name: budgets[0].name,
          groupId: budgets[0].groupId,
          cloudFileId: budgets[0].cloudFileId,
          localId: budgets[0].id,
        };
        console.error(`[Client] Auto-selected budget: "${budgets[0].name}" (${budgets[0].groupId})`);
      } else {
        // List budgets for user/Claude to pick
        console.log(`[Client] Multiple budgets found. Use --budget=<id> or set ACTUAL_BUDGET_SYNC_ID:\n`);
        budgets.forEach((b, i) => {
          const enc = b.encryptKeyId ? ' [encrypted]' : '';
          console.log(`  ${i + 1}. ${b.name} (groupId: ${b.groupId}, cloudFileId: ${b.cloudFileId})${enc}`);
        });
        console.log('');
        throw new Error(
          `Multiple budgets available. Specify one with --budget=<id> or ACTUAL_BUDGET_SYNC_ID in .env. ` +
          `IDs: ${budgets.map(b => b.groupId).join(', ')}`
        );
      }
    } else {
      await this.normalizeBudgetSelection();
    }

    this.applySelectedBudgetPassword(env);

    // Absorb a cold start with a cheap probe before the budget download, and
    // say so — a silent 30-second pause reads as a hang.
    const wake = await this.waitForServer({
      onProgress: ({ elapsedMs }) => {
        if (elapsedMs > 2000) {
          console.error(
            `[Client] Waiting for the server to start… ${Math.round(elapsedMs / 1000)}s`
          );
        }
      },
    });
    if (wake.ready && wake.wasCold) {
      console.error(`[Client] Server ready after ${(wake.elapsedMs / 1000).toFixed(1)}s`);
    }

    try {
      await this.retry(
        'Connect budget session',
        () => this.downloadAndLoadBudget(),
        {
          attempts: this.connectAttempts,
          baseDelayMs: this.retryBaseDelayMs,
          shouldRetry: error => this.isTransientActualError(error),
          beforeRetry: async () => {
            await this.resetSession();
            await this.init();
          },
        }
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to load budget. Check server URL and budget ID. (${detail})`);
    }

    await this.syncWithRecovery('Initial sync', {
      attempts: this.syncAttempts,
      rebuildSessionOnRetry: true,
      allowFailure: true,
    });

    this.state.connected = true;
    this.state.budgetId = this.config.budgetSyncId!;
    this.state.configuredAt = new Date();

    console.error(`[Client] Connected to budget: ${this.config.budgetSyncId}`);
  }

  private async promptForBudgetPassword(context: BudgetContext): Promise<string> {
    const rl = createMaskedInterface(process.stdin, process.stdout);

    try {
      const answer = await new Promise<string>((resolve, reject) => {
        rl.question(`Encryption password for "${context.name}": `, resolve);
        rl.once('error', reject);
      });
      rl.output.write('\n');
      const password = answer.trim();
      if (!password) {
        throw new Error(`Password required for encrypted budget "${context.name}".`);
      }
      return password;
    } finally {
      rl.close();
    }
  }

  async switchBudget(options: SwitchBudgetOptions): Promise<BudgetContext> {
    const env = options.env ?? process.env;
    await this.init();

    const budgetFiles = await this.listBudgets();
    persistBudgetCatalog(budgetFiles, env);

    const target = await this.resolveBudgetContext(options.budgetRef);
    if (!target) {
      throw new Error(`Budget not found: ${options.budgetRef}`);
    }

    const file = budgetFiles.find(b => b.groupId === target.groupId || b.cloudFileId === target.groupId);
    const isEncrypted = !!file?.encryptKeyId;

    let budgetPassword = options.password ?? getBudgetPassword(target.groupId, env);
    if (isEncrypted && !budgetPassword) {
      if (!options.isInteractive) {
        throw new Error(
          `Password required for encrypted budget "${target.name}". Re-run with --password or use an interactive terminal.`
        );
      }

      const prompt = options.promptForPassword ?? (context => this.promptForBudgetPassword(context));
      budgetPassword = await prompt(target);
    }

    const previousConfig = this.getConfig();
    const wasConnected = this.getState().connected;

    if (wasConnected) {
      await this.disconnect();
    }

    this.selectBudget(target.groupId);
    this.setEncryptionPassword(budgetPassword);

    try {
      await this.connect(env);
    } catch (error) {
      this.config = previousConfig;
      throw error;
    }

    const profile = {
      syncId: target.groupId,
      budgetName: target.name,
      isEncrypted,
      hasSavedPassword: !!budgetPassword,
      encryptionPassword: budgetPassword,
    };

    if (budgetPassword) {
      saveBudgetPassword(profile, budgetPassword, env);
    }
    persistSelectedBudget(profile, env);

    return target;
  }

  async disconnect(): Promise<void> {
    if (!this.initialized) return;

    await this.syncWithRecovery('Disconnect sync', {
      attempts: Math.max(2, Math.min(this.syncAttempts, 3)),
      rebuildSessionOnRetry: false,
      allowFailure: true,
    });

    await actualApi.shutdown();

    if (this.sessionDataDir && fs.existsSync(this.sessionDataDir)) {
      fs.rmSync(this.sessionDataDir, { recursive: true, force: true });
    }

    this.state.connected = false;
    this.state.synced = false;
    this.sessionDataDir = null;
    this.localBudgetId = null;
    this.initialized = false;
    this.lib = null;
    console.error('[Client] Disconnected');
  }

  async sync(options?: { attempts?: number; rebuildSessionOnRetry?: boolean; allowFailure?: boolean }): Promise<void> {
    this.ensureConnected();
    await this.syncWithRecovery('Sync', options);
  }

  ensureConnected(): void {
    if (!this.state.connected) {
      throw new Error('Not connected. Call connect() first.');
    }
  }

  getState(): SessionState {
    return { ...this.state };
  }

  getConfig(): ActualConfig {
    return { ...this.config };
  }

  getBudgetContext(): BudgetContext | null {
    return this.budgetContext;
  }

  getBudgetDataDir(): string | null {
    if (!this.sessionDataDir || !this.localBudgetId) return null;
    return path.join(this.sessionDataDir, this.localBudgetId);
  }

  getLockPath(): string {
    return path.join(this.getBaseDataDir(), '.write.lock');
  }

  async acquireWriteLock(operation: string, timeoutMs: number = 30000): Promise<() => void> {
    this.ensureBaseDataDir();
    const lockPath = this.getLockPath();
    const start = Date.now();

    while (true) {
      try {
        const fd = fs.openSync(lockPath, 'wx');
        fs.writeFileSync(fd, JSON.stringify({
          pid: process.pid,
          operation,
          createdAt: new Date().toISOString(),
        }));
        return () => {
          try {
            fs.closeSync(fd);
          } catch {}
          try {
            fs.unlinkSync(lockPath);
          } catch {}
        };
      } catch (error: any) {
        if (error?.code !== 'EEXIST') throw error;

        try {
          const stat = fs.statSync(lockPath);
          const ageMs = Date.now() - stat.mtimeMs;
          if (ageMs > 10 * 60 * 1000) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {
          continue;
        }

        if (Date.now() - start >= timeoutMs) {
          throw new Error('Timed out waiting for the Actual write lock. Another write session is still active.');
        }

        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
  }

  async prepareForWrite(): Promise<void> {
    this.ensureConnected();
    await this.syncWithRecovery('Pre-write sync', {
      attempts: this.syncAttempts,
      rebuildSessionOnRetry: true,
      allowFailure: false,
    });
  }

  markBackedUp(): void {
    this.state.backedUp = true;
  }

  get api(): ActualApiModule {
    return actualApi as unknown as ActualApiModule;
  }

  /**
   * Actual's server-handler gateway. Needed for operations the public API
   * module does not expose — notably `notes-save`, which is how account,
   * category and budget-month notes are written.
   */
  get internals(): ActualLib {
    if (!this.lib) {
      throw new Error('Actual API not initialized. Call connect() first.');
    }
    return this.lib;
  }
}

/**
 * `readline.Interface` keeps `output` off its public type even though the
 * instance carries the stream it was constructed with, and the masking logic
 * below needs to write to it directly to emit the newline the muted prompt
 * swallowed.
 */
type MaskableInterface = readline.Interface & {
  _writeToOutput?: (chunk: string) => void;
  stdoutMuted?: boolean;
  output: NodeJS.WritableStream;
};

export function maskReadlineOutput(rl: MaskableInterface): void {
  const defaultWriteToOutput = rl._writeToOutput?.bind(rl);
  rl.stdoutMuted = true;
  rl._writeToOutput = (chunk: string) => {
    if (!rl.stdoutMuted) {
      defaultWriteToOutput?.(chunk);
      return;
    }
    if (chunk.includes('\n')) {
      rl.output.write(chunk);
    }
  };
}

export function createMaskedInterface(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout
): MaskableInterface {
  const rl = readline.createInterface({
    input,
    output,
    terminal: true,
  }) as MaskableInterface;

  maskReadlineOutput(rl);
  return rl;
}
