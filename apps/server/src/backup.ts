import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Backups: one encrypted file holding the whole database and the files folder (uploads and the server's own keys).
// Each one is proved by restoring it into a scratch database before it counts. Nothing is ever written unencrypted
// to the backup folder: the plain copy exists only in a temporary folder beside it, and is removed.

export const BACKUP_SUFFIX = '.tar.gpg';
const NAME = /^nefertiti-(\d{8})-(\d{6})\.tar\.gpg$/;
/** Tables whose row counts are compared between the live database and the restored copy. */
const COUNTED = ['users', 'facts', 'messages', 'conversations', 'items', 'connectors', 'entities'] as const;

export interface BackupInfo {
  name: string;
  createdAt: string;
  bytes: number;
  /** True once this file was decrypted and restored into a scratch database and the counts matched. */
  verified: boolean;
  rows: Record<string, number>;
}

export interface BackupConfig {
  dir: string;
  passphrase: string;
  databaseUrl: string;
  filesDir: string;
  keep: number;
}

export class BackupError extends Error {}

export const backupName = (at: Date) => `nefertiti-${at.toISOString().slice(0, 10).replace(/-/g, '')}-${at.toISOString().slice(11, 19).replace(/:/g, '')}${BACKUP_SUFFIX}`;
export const isBackupName = (name: string) => NAME.test(name);

/** The backups to delete once a new one is safely written: everything but the newest `keep`. Names sort by time. */
export function toPrune(names: string[], keep: number): string[] {
  const sorted = names.filter(isBackupName).sort();
  return sorted.slice(0, Math.max(0, sorted.length - Math.max(1, keep)));
}

/** How to reach Postgres, as the environment its tools read. The password never appears on a command line. */
export function pgEnv(databaseUrl: string, database?: string): Record<string, string> {
  const url = new URL(databaseUrl);
  return {
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: database ?? decodeURIComponent(url.pathname.replace(/^\//, '')),
  };
}

interface RunOptions {
  env?: Record<string, string>;
  /** Written to file descriptor 3 and closed. Used to hand gpg the passphrase without it touching disk or arguments. */
  secret?: string;
  input?: string;
}

/** Runs a program to the end. Rejects with what it printed if it fails or is not installed. */
function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env: { ...process.env, ...opts.env }, stdio: ['pipe', 'pipe', 'pipe', opts.secret === undefined ? 'ignore' : 'pipe'] });
    let out = '';
    let err = '';
    child.stdout!.on('data', (d) => (out += d));
    child.stderr!.on('data', (d) => (err = (err + d).slice(-2000)));
    child.on('error', (e: NodeJS.ErrnoException) => reject(new BackupError(e.code === 'ENOENT' ? `${cmd} is not installed here. Backups run inside the server's container image.` : `${cmd} could not start.`)));
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new BackupError(`${cmd} failed: ${err.trim().split('\n').slice(-2).join(' ') || `exit ${code}`}`))));
    // A program that stops before reading what it is sent breaks the pipe. That must not take the server down:
    // without a listener the error is thrown from nowhere and the process exits, leaving the backup half done.
    // The failure itself is reported by the exit code above.
    const quiet = () => {};
    child.stdin!.on('error', quiet);
    if (opts.secret !== undefined) {
      const secret = child.stdio[3] as NodeJS.WritableStream;
      secret.on('error', quiet);
      secret.end(opts.secret);
    }
    child.stdin!.end(opts.input ?? '');
  });
}

const gpgArgs = (home: string) => ['--batch', '--yes', '--quiet', '--no-tty', '--homedir', home, '--pinentry-mode', 'loopback', '--passphrase-fd', '3'];
const sql = (cfg: BackupConfig, database: string, query: string) => run('psql', ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', query], { env: pgEnv(cfg.databaseUrl, database) });

async function counts(cfg: BackupConfig, database: string): Promise<Record<string, number>> {
  const out = await sql(cfg, database, COUNTED.map((t) => `select '${t}', count(*) from ${t}`).join(' union all '));
  return Object.fromEntries(out.trim().split('\n').filter(Boolean).map((l) => l.split('|')).map(([t, n]) => [t!, Number(n)]));
}

const sidecar = (dir: string, name: string) => path.join(dir, `${name}.json`);

export async function listBackups(dir: string): Promise<BackupInfo[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter(isBackupName).sort().reverse();
  } catch {
    return [];
  }
  const out: BackupInfo[] = [];
  for (const name of names) {
    try {
      const info = JSON.parse(await readFile(sidecar(dir, name), 'utf8')) as BackupInfo;
      out.push({ name, createdAt: info.createdAt, bytes: (await stat(path.join(dir, name))).size, verified: Boolean(info.verified), rows: info.rows ?? {} });
    } catch {
      // A backup with no record beside it was not finished or not checked; it is listed as unverified.
      const s = await stat(path.join(dir, name)).catch(() => null);
      if (s) out.push({ name, createdAt: s.mtime.toISOString(), bytes: s.size, verified: false, rows: {} });
    }
  }
  return out;
}

/** Decrypts a backup into `into` and unpacks it there: `db.sql` and a `files` folder. */
async function open(cfg: BackupConfig, file: string, into: string): Promise<void> {
  const home = path.join(into, '.gnupg');
  await mkdir(home, { recursive: true, mode: 0o700 });
  await run('gpg', [...gpgArgs(home), '--decrypt', '--output', path.join(into, 'backup.tar'), file], { secret: cfg.passphrase });
  await run('tar', ['-xf', path.join(into, 'backup.tar'), '-C', into]);
  await rm(path.join(into, 'backup.tar'), { force: true });
}

/**
 * Proves a backup can be restored: decrypts it, loads it into a scratch database, and compares row counts with
 * what the live database held when it was taken. The scratch database is dropped whatever happens.
 */
async function verify(cfg: BackupConfig, file: string, expected: Record<string, number>, work: string): Promise<void> {
  const scratch = `nefertiti_verify_${Date.now()}`;
  const into = path.join(work, 'verify');
  await mkdir(into, { recursive: true });
  await open(cfg, file, into);
  await sql(cfg, 'postgres', `create database ${scratch}`);
  try {
    await run('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', path.join(into, 'db.sql')], { env: pgEnv(cfg.databaseUrl, scratch) });
    const got = await counts(cfg, scratch);
    for (const t of COUNTED) if (got[t] !== expected[t]) throw new BackupError(`The restored copy has ${got[t] ?? 'no'} rows in ${t}, but the live database had ${expected[t]}.`);
    await stat(path.join(into, 'files'));
  } finally {
    await sql(cfg, 'postgres', `drop database if exists ${scratch} with (force)`).catch(() => {});
  }
}

/** A backup's or a restore's temporary folder. */
const isWorkName = (name: string) => name.startsWith('.work-') || name.startsWith('.restore-');

/**
 * Which entries of the files folder go into a backup. Left out:
 * - `lost+found`, which a freshly formatted volume has at its root, owned by root and closed to everyone else:
 *   copying it fails, and a copy of it left behind is unreadable to whoever mounts the volume next.
 * - the backup folder itself and any temporary folder, when backups are kept inside the files folder.
 */
export function stageable(names: string[], filesDir: string, backupDir: string): string[] {
  const backups = path.resolve(backupDir);
  return names.filter((name) => {
    if (name === 'lost+found' || isWorkName(name)) return false;
    const full = path.resolve(filesDir, name);
    return full !== backups && !backups.startsWith(full + path.sep);
  });
}

/**
 * Removes temporary folders a backup or restore left behind when the server was stopped half way. They hold a
 * plain copy of the data, and a folder in them that only its owner can open stops Kubernetes mounting the volume
 * (it sets the group on every file first and gives up at the first one it cannot read). Returns how many went.
 */
export async function clearStale(dir: string): Promise<number> {
  let cleared = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!isWorkName(name)) continue;
    await rm(path.join(dir, name), { recursive: true, force: true }).then(
      () => (cleared += 1),
      () => {},
    );
  }
  return cleared;
}

/** Takes a backup, proves it, and only then removes the oldest ones. Returns what was written. */
export async function takeBackup(cfg: BackupConfig, now = new Date()): Promise<BackupInfo> {
  if (!cfg.passphrase) throw new BackupError('No BACKUP_PASSPHRASE is set, and backups are never written unencrypted.');
  await mkdir(cfg.dir, { recursive: true });
  const name = backupName(now);
  const final = path.join(cfg.dir, name);
  // The plain copy lives only here, on the same volume so the finished file can be moved into place in one step.
  const work = await mkdtemp(path.join(cfg.dir, '.work-'));
  try {
    const stage = path.join(work, 'stage');
    await mkdir(stage, { recursive: true });
    // Counted just before the dump; the check below expects the restored copy to match.
    const rows = await counts(cfg, pgEnv(cfg.databaseUrl).PGDATABASE!);
    await run('pg_dump', ['--no-owner', '--no-privileges', '--clean', '--if-exists', '--file', path.join(stage, 'db.sql')], { env: pgEnv(cfg.databaseUrl) });
    await mkdir(cfg.filesDir, { recursive: true });
    const staged = path.join(stage, 'files');
    await mkdir(staged);
    for (const name of stageable(await readdir(cfg.filesDir), cfg.filesDir, cfg.dir)) await run('cp', ['-a', path.resolve(cfg.filesDir, name), staged]);
    await run('tar', ['-cf', path.join(work, 'backup.tar'), '-C', stage, 'db.sql', 'files']);
    const home = path.join(work, '.gnupg');
    await mkdir(home, { recursive: true, mode: 0o700 });
    const encrypted = path.join(work, name);
    await run('gpg', [...gpgArgs(home), '--symmetric', '--cipher-algo', 'AES256', '--output', encrypted, path.join(work, 'backup.tar')], { secret: cfg.passphrase });
    await rm(path.join(work, 'backup.tar'), { force: true });
    await rm(stage, { recursive: true, force: true });

    await verify(cfg, encrypted, rows, work);

    const info: BackupInfo = { name, createdAt: now.toISOString(), bytes: (await stat(encrypted)).size, verified: true, rows };
    await rename(encrypted, final);
    await writeFile(sidecar(cfg.dir, name), JSON.stringify(info, null, 2));
    // Old ones go only now, when a newer proven one is in place.
    for (const old of toPrune((await readdir(cfg.dir)).filter(isBackupName), cfg.keep)) {
      await rm(path.join(cfg.dir, old), { force: true });
      await rm(sidecar(cfg.dir, old), { force: true });
    }
    return info;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/**
 * Puts a backup back: replaces the database contents and the files folder with what the backup holds.
 * Run with the server stopped or restart it straight after; anything newer than the backup is lost.
 */
export async function restoreBackup(cfg: BackupConfig, file: string): Promise<{ rows: Record<string, number> }> {
  if (!cfg.passphrase) throw new BackupError('BACKUP_PASSPHRASE is needed to open a backup.');
  await stat(file).catch(() => {
    throw new BackupError(`There is no backup at ${file}.`);
  });
  const work = await mkdtemp(path.join(path.dirname(path.resolve(file)), '.restore-'));
  try {
    await open(cfg, file, work);
    await run('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', path.join(work, 'db.sql')], { env: pgEnv(cfg.databaseUrl) });
    await mkdir(cfg.filesDir, { recursive: true });
    await run('cp', ['-a', `${path.join(work, 'files')}/.`, path.resolve(cfg.filesDir)]);
    return { rows: await counts(cfg, pgEnv(cfg.databaseUrl).PGDATABASE!) };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
