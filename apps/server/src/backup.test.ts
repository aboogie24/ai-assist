import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backupName, isBackupName, pgEnv, toPrune } from './backup.ts';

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
