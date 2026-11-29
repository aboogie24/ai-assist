import { BackupError, restoreBackup } from './backup.ts';
import { env } from './env.ts';

// Puts a backup back. Run inside the server's container:
//   pnpm --filter @ai-assist/server restore /backups/nefertiti-YYYYMMDD-HHMMSS.tar.gpg --yes
// It replaces the database contents and the files folder with what the backup holds. Restart the server afterwards.

const [file, ...flags] = process.argv.slice(2).filter((a) => a !== '--');
if (!file || file.startsWith('-')) {
  console.error('Usage: restore <backup file> --yes');
  process.exit(2);
}
if (!flags.includes('--yes')) {
  console.error(`This replaces everything in the database and the files folder with the contents of ${file}.\nAnything newer than that backup is lost. Run it again with --yes to go ahead.`);
  process.exit(2);
}
try {
  const { rows } = await restoreBackup({ dir: env.backupDir, passphrase: env.backupPassphrase, databaseUrl: env.databaseUrl, filesDir: env.filesDir, keep: env.backupKeep }, file);
  console.log('Restored. Rows now in the database:');
  for (const [table, n] of Object.entries(rows)) console.log(`  ${table}: ${n}`);
  console.log('Restart the server so it picks up the restored data.');
} catch (err) {
  console.error(err instanceof BackupError ? err.message : err);
  process.exit(1);
}
