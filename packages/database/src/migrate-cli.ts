import path from 'node:path';
import { createLogger, loadDatabaseEnv } from '@sp/config';
import { runMigrations } from './migrate.js';

const logger = createLogger('migrate');

async function main(): Promise<void> {
  const env = loadDatabaseEnv();
  // MIGRATIONS_DIR is set in the container image; in development, run from packages/database.
  const folder = process.env['MIGRATIONS_DIR'] ?? path.resolve(process.cwd(), 'migrations');
  logger.info('Applying migrations', { folder });
  await runMigrations(env.DATABASE_URL, folder);
  logger.info('Migrations applied');
}

main().catch((error: unknown) => {
  logger.error('Migration failed', { error });
  process.exitCode = 1;
});
