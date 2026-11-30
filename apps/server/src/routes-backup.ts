import type { BackupStatus } from '@ai-assist/core';
import type { FastifyInstance } from 'fastify';
import { BackupError, clearStale, listBackups, takeBackup, type BackupConfig } from './backup.ts';
import { users } from './db/schema.ts';
import { HttpError, type Ctx } from './http.ts';
import { isTime, isTimeOfDay, localTime } from './proactive.ts';

const TICK_MS = 5 * 60_000;
/** After a failed backup, the next automatic try waits this long. */
const RETRY_AFTER_MS = 60 * 60_000;

/** Nightly encrypted backups, each proved by a trial restore, and a way to take one now. */
export function backupRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;
  const cfg: BackupConfig = { dir: env.backupDir, passphrase: env.backupPassphrase, databaseUrl: env.databaseUrl, filesDir: env.filesDir, keep: env.backupKeep };
  // Anything a backup left half done when the server last stopped is cleared before the next one starts.
  void clearStale(cfg.dir).then((n) => n > 0 && app.log.warn(`Removed ${n} unfinished backup ${n === 1 ? 'folder' : 'folders'} left from a previous run.`));
  const enabled = Boolean(cfg.dir && cfg.passphrase);
  const at = isTimeOfDay(env.backupAt) ? env.backupAt : '03:00';
  let running = false;
  let lastError: string | null = null;
  let failedAt = 0;

  if (cfg.dir && !cfg.passphrase) app.log.warn('BACKUP_DIR is set but BACKUP_PASSPHRASE is not: backups are off, because they are never written unencrypted.');

  async function run(): Promise<void> {
    if (running) throw new HttpError(409, 'busy', 'A backup is already being taken.');
    running = true;
    try {
      const info = await takeBackup(cfg);
      lastError = null;
      app.log.info({ name: info.name, bytes: info.bytes }, 'backup taken and verified');
    } catch (err) {
      lastError = err instanceof BackupError ? err.message : 'The backup failed.';
      failedAt = Date.now();
      app.log.error({ err: err instanceof BackupError ? err.message : err }, 'backup failed');
      // The owner hears about it wherever they asked to be notified.
      for (const u of await db.select({ id: users.id }).from(users)) await ctx.notify(u.id, { title: 'Last night\'s backup failed', tag: 'backup-failed' });
      throw err;
    } finally {
      running = false;
    }
  }

  const status = async (): Promise<BackupStatus> => ({
    enabled,
    reason: enabled ? null : !cfg.dir ? 'No backup folder is set on this server (BACKUP_DIR).' : 'No BACKUP_PASSPHRASE is set, and backups are never written unencrypted.',
    at,
    keep: cfg.keep,
    running,
    lastError,
    backups: enabled ? (await listBackups(cfg.dir)).slice(0, 30) : [],
  });

  app.get('/backups', async (req): Promise<BackupStatus> => {
    await ctx.requireUser(req);
    return status();
  });

  app.post('/backups/run', async (req): Promise<BackupStatus> => {
    await ctx.requireUser(req);
    if (!enabled) throw new HttpError(409, 'backups_off', (await status()).reason!);
    try {
      await run();
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(500, 'backup_failed', lastError ?? 'The backup failed.');
    }
    return status();
  });

  if (!enabled) return;

  // Every few minutes: if it is past the set time where the owner is and today has no backup yet, take one.
  const timer = setInterval(async () => {
    if (running || Date.now() - failedAt < RETRY_AFTER_MS) return;
    try {
      const [owner] = await db.select({ timezone: users.timezone }).from(users).limit(1);
      if (!owner) return;
      const now = new Date();
      const local = localTime(now, owner.timezone);
      if (!isTime(local.minutes, at)) return;
      const done = (await listBackups(cfg.dir)).some((b) => b.verified && localTime(new Date(b.createdAt), owner.timezone).date === local.date);
      if (!done) await run();
    } catch {
      // Already logged and reported by run().
    }
  }, TICK_MS);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}
