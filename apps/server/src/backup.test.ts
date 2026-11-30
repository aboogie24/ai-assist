import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { backupName, clearStale, isBackupName, pgEnv, stageable, toPrune } from './backup.ts';

test('backup names sort by time and are recognised', () => {
  const a = backupName(new Date('2026-11-29T03:00:05Z'));
  assert.equal(a, 'nefertiti-20261129-030005.tar.gpg');
  assert.ok(isBackupName(a));
  for (const no of ['nefertiti-20261129-030005.tar', 'other-20261129-030005.tar.gpg', '.work-abc', 'nefertiti-20261129-030005.tar.gpg.json', '../nefertiti-20261129-030005.tar.gpg']) assert.ok(!isBackupName(no), no);
  assert.ok(a < backupName(new Date('2026-11-30T03:00:05Z')));
});

test('only the oldest beyond the keep count are pruned, and never the last one', () => {
  const names = ['nefertiti-20261103-030000.tar.gpg', 'nefertiti-20261101-030000.tar.gpg', 'nefertiti-20261102-030000.tar.gpg', 'notes.txt', 'nefertiti-20261101-030000.tar.gpg.json'];
  assert.deepEqual(toPrune(names, 2), ['nefertiti-20261101-030000.tar.gpg']);
  assert.deepEqual(toPrune(names, 14), []);
  assert.deepEqual(toPrune(names, 0), ['nefertiti-20261101-030000.tar.gpg', 'nefertiti-20261102-030000.tar.gpg']);
  assert.deepEqual(toPrune([], 14), []);
});

test('the database address becomes environment for the Postgres tools', () => {
  assert.deepEqual(pgEnv('postgres://nefertiti:p%40ss@db.internal:5433/nefertiti'), { PGHOST: 'db.internal', PGPORT: '5433', PGUSER: 'nefertiti', PGPASSWORD: 'p@ss', PGDATABASE: 'nefertiti' });
  assert.equal(pgEnv('postgres://u:p@h/main', 'scratch').PGDATABASE, 'scratch');
  assert.equal(pgEnv('postgres://u:p@h/main').PGPORT, '5432');
});

test('a volume\'s lost+found, temporary folders and the backup folder itself stay out of a backup', () => {
  assert.deepEqual(stageable(['uploads', 'lost+found', 'keys.json', '.work-abc', '.restore-x'], '/data/files', '/data/backups'), ['uploads', 'keys.json']);
  // Backups kept inside the files folder are not copied into themselves, at any depth.
  assert.deepEqual(stageable(['uploads', 'backups'], '/data', '/data/backups'), ['uploads']);
  assert.deepEqual(stageable(['uploads', 'var'], '/data', '/data/var/backups'), ['uploads']);
  // A folder that only shares a prefix with the backup folder is kept.
  assert.deepEqual(stageable(['backups-old'], '/data', '/data/backups'), ['backups-old']);
});

test('folders left by an unfinished backup are cleared, and finished backups are not touched', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nef-backup-'));
  await mkdir(path.join(dir, '.work-abc', 'stage', 'files', 'lost+found'), { recursive: true, mode: 0o700 });
  await mkdir(path.join(dir, '.restore-def', '.gnupg'), { recursive: true, mode: 0o700 });
  await writeFile(path.join(dir, 'nefertiti-20261130-070000.tar.gpg'), 'x');
  assert.equal(await clearStale(dir), 2);
  assert.deepEqual(await readdir(dir), ['nefertiti-20261130-070000.tar.gpg']);
  assert.equal(await clearStale(dir), 0);
  assert.equal(await clearStale(path.join(dir, 'missing')), 0);
});
