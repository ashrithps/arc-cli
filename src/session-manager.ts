import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { makePrivateDir, writePrivateFile } from './utils/private-files.js';

export interface SessionStatus {
  pid: number;
  socketPath: string;
  startedAt: string;
  cwd: string;
  budgetRef?: string;
  budgetGroupId?: string;
  budgetName?: string;
}

export interface DaemonResponse {
  ok: boolean;
  stdout: string;
  stderr: string;
  error?: string;
}

function getRuntimeDir(): string {
  // On Linux the temp folder is everyone's: the log and the socket are for this
  // user only, and a folder of someone else's is never used.
  const uid = process.getuid?.();
  for (const name of ['arc-daemon', `arc-daemon-${uid}`]) {
    const dir = path.join(os.tmpdir(), name);
    makePrivateDir(dir);
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || (uid !== undefined && stat.uid !== uid)) continue;
    if (uid !== undefined && stat.mode & 0o077) fs.chmodSync(dir, 0o700);
    return dir;
  }
  throw new Error(`${path.join(os.tmpdir(), 'arc-daemon')} belongs to someone else.`);
}

export function getSocketPath(): string {
  return path.join(getRuntimeDir(), 'daemon.sock');
}

export function getStatusPath(): string {
  return path.join(getRuntimeDir(), 'daemon.json');
}

export function getLogPath(): string {
  return path.join(getRuntimeDir(), 'daemon.log');
}

export function readStatus(): SessionStatus | null {
  try {
    return JSON.parse(fs.readFileSync(getStatusPath(), 'utf8'));
  } catch {
    return null;
  }
}

export function writeStatus(status: SessionStatus): void {
  writePrivateFile(getStatusPath(), JSON.stringify(status, null, 2));
}

export function clearStatus(): void {
  try { fs.unlinkSync(getStatusPath()); } catch {}
  try { fs.unlinkSync(getSocketPath()); } catch {}
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function isDaemonRunning(): boolean {
  const status = readStatus();
  const running = !!(status && isProcessAlive(status.pid) && fs.existsSync(status.socketPath));
  if (!running && status) {
    clearStatus();
  }
  return running;
}

export async function waitForDaemon(timeoutMs: number = 10000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (isDaemonRunning()) return true;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return false;
}

export function startDaemonProcess(cwd: string, budgetRef?: string): void {
  clearStatus();
  const logFd = fs.openSync(getLogPath(), 'a', 0o600);
  const daemonEntry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'session-daemon.ts');
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', daemonEntry],
    {
      cwd,
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: {
        ...process.env,
        ARC_DAEMON_SOCKET: getSocketPath(),
        ...(budgetRef ? { ARC_DAEMON_BUDGET: budgetRef } : {}),
        ARC_CONNECT_RETRIES: process.env.ARC_CONNECT_RETRIES || '10',
        ARC_SYNC_RETRIES: process.env.ARC_SYNC_RETRIES || '10',
        ARC_RETRY_BASE_DELAY_MS: process.env.ARC_RETRY_BASE_DELAY_MS || '2500',
      },
    }
  );
  child.unref();
  fs.closeSync(logFd);
}

export function stopDaemonProcess(): boolean {
  const status = readStatus();
  if (!status) {
    clearStatus();
    return false;
  }
  try {
    process.kill(status.pid, 'SIGTERM');
  } catch {}
  clearStatus();
  return true;
}

export async function sendDaemonRequest(payload: unknown, timeoutMs: number = 30000): Promise<DaemonResponse> {
  const status = readStatus();
  if (!status || !fs.existsSync(status.socketPath)) {
    throw new Error('Arc daemon is not running.');
  }

  return await new Promise((resolve, reject) => {
    const client = net.createConnection(status.socketPath);
    let data = '';
    const timer = setTimeout(() => {
      client.destroy();
      reject(new Error('Timed out waiting for Arc daemon response.'));
    }, timeoutMs);

    client.on('connect', () => {
      client.write(`${JSON.stringify(payload)}\n`);
    });
    client.on('data', chunk => {
      data += chunk.toString();
    });
    client.on('end', () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(data));
      } catch (error) {
        reject(error);
      }
    });
    client.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
