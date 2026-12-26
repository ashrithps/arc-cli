import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { ActualClient } from './client.js';
import { getArcBackupsDir, getArcHome } from './runtime-paths.js';
import { closeOldBackups, giveToFolderOwner, makePrivateDir } from './utils/private-files.js';

// Every line here goes to stderr. Backups run before the first write of a
// session, which over `arc mcp` (stdio) is in the middle of a JSON-RPC
// exchange: a line on stdout there corrupts the protocol stream, and under
// `--json` it corrupts the JSON a script reads.

/** Makes the backups folder, readable by this user only. */
function ensureBackupsDir(dir: string): void {
  makePrivateDir(dir);
  // A link points at a folder the person chose; its permissions are theirs.
  if (!fs.lstatSync(dir).isSymbolicLink()) fs.chmodSync(dir, 0o700);
}

/** `file`, or `file` with -2, -3… before its extension while the name is taken. */
function freeName(file: string, taken: (candidate: string) => boolean = fs.existsSync): string {
  const ext = file.endsWith('.tar.gz') ? '.tar.gz' : path.extname(file);
  const stem = file.slice(0, file.length - ext.length);
  let candidate = file;
  for (let n = 2; taken(candidate); n++) candidate = `${stem}-${n}${ext}`;
  return candidate;
}

const sameFile = (a: string, b: string) =>
  fs.statSync(a).size === fs.statSync(b).size && fs.readFileSync(a).equals(fs.readFileSync(b));

/** Moves one file into the backups folder without ever overwriting. False if it was already there. */
function moveBackup(from: string, to: string): boolean {
  // Closed before it moves: a link or a copy keeps the permissions it had.
  try { if (process.getuid?.() !== 0) fs.chmodSync(from, 0o600); } catch { /* not this user's file: it moves as it is */ }
  for (let target = to; ; target = freeName(to)) {
    if (fs.existsSync(target)) {
      if (sameFile(from, target)) {
        fs.unlinkSync(from);
        return false;
      }
      continue;
    }
    try {
      // Both fail, rather than overwrite, if another arc process took the name.
      try {
        fs.linkSync(from, target);
      } catch (error: any) {
        if (error?.code === 'EEXIST' || error?.code === 'ENOENT') throw error;
        // No hard links here (another disk): copy, compare, and leave no half copy.
        try {
          fs.copyFileSync(from, target, fs.constants.COPYFILE_EXCL);
          if (!sameFile(from, target)) throw new Error(`${target} differs from ${from}`);
        } catch (copyError: any) {
          if (copyError?.code !== 'EEXIST') fs.rmSync(target, { force: true });
          throw copyError;
        }
      }
    } catch (error: any) {
      if (error?.code === 'EEXIST') continue;
      throw error;
    }
    fs.unlinkSync(from);
    return true;
  }
}

/**
 * Up to 1.1.1 an installed arc saved its backups inside `~/.arc-cli/app`, the
 * folder every update deletes. Moves any still there to the backups folder and
 * returns how many. install.sh does the same before it replaces the app; this
 * covers the ones an older arc that was still running saved afterwards.
 */
export function moveOldBackups(env: NodeJS.ProcessEnv = process.env): number {
  const from = path.join(getArcHome(env), 'app', 'backups');
  if (!fs.existsSync(from) || fs.lstatSync(from).isSymbolicLink()) return 0;
  const to = getArcBackupsDir(env);
  let moved = 0;
  const walk = (dir: string, dest: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file, path.join(dest, entry.name));
      else if (entry.isFile() && entry.name !== '.DS_Store') {
        ensureBackupsDir(to);
        makePrivateDir(dest);
        try {
          if (moveBackup(file, path.join(dest, entry.name))) moved++;
        } catch (error: any) {
          // Another arc process starting at the same moment moved it.
          if (error?.code !== 'ENOENT' || fs.existsSync(file)) throw error;
        }
      }
    }
    try { fs.rmdirSync(dir); } catch { /* not empty: something arc doesn't move */ }
  };
  walk(from, to);
  return moved;
}

/** `moveOldBackups` for the start of a command: reports on stderr, never throws. */
export function moveOldBackupsAtStart(env: NodeJS.ProcessEnv = process.env): void {
  try {
    const moved = moveOldBackups(env);
    if (moved) console.error(`[Backup] Moved ${moved} backup${moved === 1 ? '' : 's'} to ${getArcBackupsDir(env)}`);
  } catch (error) {
    console.error(
      `[Backup] Could not move the backups in ${path.join(getArcHome(env), 'app', 'backups')} to ` +
      `${getArcBackupsDir(env)}: ${error instanceof Error ? error.message : String(error)}. They are still there.`
    );
  }
}

export class BackupManager {
  private backupDir: string;
  private sessionBackupPath: string | null = null;

  constructor(backupDir: string = getArcBackupsDir()) {
    this.backupDir = path.resolve(backupDir);
  }

  async ensureBackup(client: ActualClient): Promise<string> {
    if (this.sessionBackupPath) return this.sessionBackupPath;

    ensureBackupsDir(this.backupDir);
    closeOldBackups(this.backupDir);

    const budgetDir = client.getBudgetDataDir();

    if (!budgetDir || !fs.existsSync(budgetDir)) {
      throw new Error('Budget data directory not found for the active session. Run connect first.');
    }

    const now = new Date();
    const timestamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    // Every arc process on this machine saves here, and zip adds to an archive
    // that already exists.
    const backupFile = freeName(
      path.join(this.backupDir, `backup-${timestamp}.zip`),
      zip => fs.existsSync(zip) || fs.existsSync(zip.replace(/\.zip$/, '.tar.gz'))
    );

    try {
      execSync(
        `umask 077 && cd "${budgetDir}" && zip -r "${path.resolve(backupFile)}" . -x "*.DS_Store"`,
        { stdio: 'pipe', timeout: 30000 }
      );
    } catch (err) {
      // Fallback: copy directory as tar.gz if zip not available
      try {
        const tarFile = backupFile.replace(/\.zip$/, '.tar.gz');
        execSync(
          `umask 077 && tar -czf "${path.resolve(tarFile)}" -C "${budgetDir}" .`,
          { stdio: 'pipe', timeout: 30000 }
        );
        giveToFolderOwner(tarFile);
        this.sessionBackupPath = tarFile;
        client.markBackedUp();
        const stat = fs.statSync(tarFile);
        console.error(`[Backup] Created: ${tarFile} (${(stat.size / 1024).toFixed(1)} KB)`);
        return tarFile;
      } catch {
        throw new Error(`Failed to create backup. Neither zip nor tar available.`);
      }
    }

    const stat = fs.statSync(backupFile);
    if (stat.size === 0) {
      fs.unlinkSync(backupFile);
      throw new Error('Backup file is empty — budget data may be missing.');
    }

    giveToFolderOwner(backupFile);
    this.sessionBackupPath = backupFile;
    client.markBackedUp();
    console.error(`[Backup] Created: ${backupFile} (${(stat.size / 1024).toFixed(1)} KB)`);
    return backupFile;
  }

  getSessionBackup(): string | null {
    return this.sessionBackupPath;
  }

  getBackupDir(): string {
    return this.backupDir;
  }

  listBackups(): string[] {
    if (!fs.existsSync(this.backupDir)) return [];

    return fs.readdirSync(this.backupDir)
      .filter(f => f.startsWith('backup-') && (f.endsWith('.zip') || f.endsWith('.tar.gz')))
      .sort()
      .reverse();
  }

  cleanOldBackups(keepCount: number = 10): number {
    if (!Number.isInteger(keepCount) || keepCount < 0) {
      throw new Error('--keep must be the number of backups to keep, e.g. --keep=10');
    }
    const backups = this.listBackups();
    if (backups.length <= keepCount) return 0;

    const toRemove = backups.slice(keepCount);
    for (const file of toRemove) {
      fs.unlinkSync(path.join(this.backupDir, file));
    }

    console.error(`[Backup] Cleaned ${toRemove.length} old backups, kept ${keepCount}`);
    return toRemove.length;
  }
}
