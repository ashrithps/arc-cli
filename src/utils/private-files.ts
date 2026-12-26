/**
 * Files that hold a password, a token or a budget: readable by the person whose
 * they are and by nobody else on the computer, from the moment they exist.
 *
 * Up to 1.2.0 config.json was written with the shell's usual permissions, so on
 * a computer without a keychain, or one never paired, every other account on it
 * could read the budget's password. `keepArcFilesPrivate` puts that right.
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getArcBackupsDir, getArcDataDir, getArcHome } from '../runtime-paths.js';

const OWNER_FILE = 0o600;
const OWNER_DIR = 0o700;
const OTHERS = 0o077;

const asRoot = () => process.getuid?.() === 0;
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code ?? '';

/**
 * Makes a folder (and any above it that are missing) for its owner only. One
 * that is there stays as it is. Under sudo a new one belongs to whoever owns
 * the folder it is in: left to root, they could not open it.
 */
export function makePrivateDir(dir: string): void {
  const first = fs.mkdirSync(dir, { recursive: true, mode: OWNER_DIR });
  if (!first || !asRoot()) return;
  const { uid, gid } = fs.statSync(path.dirname(first));
  if (uid === 0) return;
  for (let made = path.resolve(dir); made.length >= first.length; made = path.dirname(made)) fs.lchownSync(made, uid, gid);
}

/** The file itself where `file` is a link: a config.json kept elsewhere stays there, or is made there. */
function throughLink(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    try {
      return path.resolve(path.dirname(file), fs.readlinkSync(file));
    } catch {
      return file;
    }
  }
}

/**
 * Writes a whole file that nobody else can read, not even while it is being
 * written: into a new private file beside it, which then takes its place. A
 * crash leaves the old one whole.
 */
export function writePrivateFile(file: string, text: string): void {
  makePrivateDir(path.dirname(file));
  const target = throughLink(file);
  const old = fs.statSync(target, { throwIfNoEntry: false });
  const tmp = `${target}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  try {
    // 'wx': never into a file that is there already, whose permissions would stay.
    const fd = fs.openSync(tmp, 'wx', OWNER_FILE);
    try {
      if (asRoot()) {
        // Under sudo the file is the person's, or they could not read it again.
        const owner = old && old.uid !== 0 ? old : fs.statSync(path.dirname(target));
        if (owner.uid !== 0) fs.fchownSync(fd, owner.uid, owner.gid);
      }
      fs.writeFileSync(fd, text, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    // A file that can't be replaced (mounted on its own into a container, or in
    // a folder this user can't write to): closed first, written after.
    if (!old || !['EBUSY', 'EXDEV', 'EACCES', 'EPERM', 'EROFS'].includes(errorCode(error))) throw error;
    if (old.mode & OTHERS) {
      // Someone else's file, shared on purpose: saving still has to work.
      try { fs.chmodSync(target, OWNER_FILE); } catch { /* said at the start of a command */ }
    }
    fs.writeFileSync(target, text, 'utf8');
  }
}

/** What arc keeps in its folder that says something about the person or lets someone in. */
const PRIVATE_FILES = [
  'config.json', 'secrets.json', 'agent.json', 'agent-policy.json', 'agent-audit.json', 'agent-spool.jsonl', 'activity.jsonl',
  'app/.env',
];
const LEFT_OVER = /^(config|secrets|agent|agent-policy|agent-audit)\.json\..*\.tmp$/;
const BACKUP = /^backup-.*\.(zip|tar\.gz)$/;

/** Closes one file or folder to others. False when it is there, open, and not this user's to close. */
function close(target: string, kind: 'file' | 'dir'): boolean {
  try {
    const stat = kind === 'dir' ? fs.lstatSync(target) : fs.statSync(target);
    if (kind === 'dir' ? !stat.isDirectory() : !stat.isFile()) return true;
    // What root made in someone's folder is theirs to read: closed, it wouldn't be.
    if (asRoot() && stat.uid === 0 && fs.statSync(path.dirname(target)).uid !== 0) return true;
    if (stat.mode & OTHERS) fs.chmodSync(target, stat.mode & OWNER_DIR);
    return true;
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes(errorCode(error));
  }
}

function names(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** A file another program made for arc under sudo: to whoever owns the folder it is in. */
export function giveToFolderOwner(file: string): void {
  if (!asRoot()) return;
  const { uid, gid } = fs.statSync(path.dirname(file));
  if (uid === 0) return;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    // Only one root just made, never another file put in its place by a link.
    const stat = fs.fstatSync(fd);
    if (stat.isFile() && stat.uid === 0 && stat.nlink === 1) fs.fchownSync(fd, uid, gid);
  } finally {
    fs.closeSync(fd);
  }
}

/** The folder of budget copies arc makes while it works. It is arc's own, also inside a data folder the person chose. */
export function closeSessionsDir(dir: string): void {
  close(dir, 'dir');
}

/** Backups made before 1.2.1. In a linked folder only arc's own files are touched, never the folder. */
export function closeOldBackups(dir: string): void {
  for (const name of names(dir)) if (BACKUP.test(name)) close(path.join(dir, name), 'file');
}

/**
 * Closes to others what an earlier arc left open in `~/.arc-cli`. Returns the
 * files others can still read, because they are not this user's to close.
 *
 * A folder that is a link was chosen by the person, and so was the folder
 * itself with ARC_CONFIG_DIR: their permissions stay, arc's files in them don't.
 */
export function keepArcFilesPrivate(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = getArcHome(env);
  const folder = fs.lstatSync(home, { throwIfNoEntry: false });
  if (process.platform === 'win32' || !folder) return [];

  const own = !env.ARC_CONFIG_DIR && folder.isDirectory();
  const person = fs.statSync(path.dirname(home));
  if (asRoot() && own && person.uid !== 0) {
    // sudo in someone's home. The folder is theirs and closed; what root made in
    // it earlier stays readable for them, and nobody else gets to it.
    if (folder.uid === 0) fs.lchownSync(home, person.uid, person.gid);
    close(home, 'dir');
    return [];
  }

  const open = [
    ...PRIVATE_FILES,
    ...names(home).filter(name => LEFT_OVER.test(name)),
  ].map(name => path.join(home, name)).filter(file => !close(file, 'file'));
  const backups = getArcBackupsDir(env);
  // Not through a link: that can be a slow disk, and this runs at every start.
  if (fs.lstatSync(backups, { throwIfNoEntry: false })?.isDirectory()) closeOldBackups(backups);
  for (const dir of [backups, getArcDataDir(env), path.join(getArcDataDir(env), 'sessions'), path.join(home, 'pending'), path.join(home, 'kept-files')]) {
    close(dir, 'dir');
  }
  // An arc that root installed for everyone has a program in it and no settings:
  // closed, nobody else could run it.
  const program = asRoot() && !fs.existsSync(path.join(home, 'config.json'));
  if (own && !program) close(home, 'dir');
  return fs.statSync(home).mode & 0o011 ? open : [];
}

/** `keepArcFilesPrivate` for the start of a command: speaks on stderr, once, only when a file stays open. Never throws. */
export function keepArcFilesPrivateAtStart(env: NodeJS.ProcessEnv = process.env): void {
  try {
    const open = keepArcFilesPrivate(env);
    if (!open.length) return;
    const stamp = path.join(getArcHome(env), '.open-files-said');
    if (fs.existsSync(stamp)) return;
    console.error(`arc: other accounts on this computer may be able to read ${open.join(' and ')}. Another account owns it, so arc can't change that.`);
    fs.writeFileSync(stamp, '');
  } catch { /* it must not stop the command */ }
}
