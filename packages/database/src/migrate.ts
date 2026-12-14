import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

/** Arbitrary constant naming this app's migration lock within the database. */
const MIGRATION_LOCK_KEY = 7_203_114_901;

/**
 * Applies every pending migration in `migrationsFolder`, then closes its connection.
 *
 * Holds a PostgreSQL advisory lock while it runs, so two processes that start at the same
 * time apply the migrations one after the other instead of colliding.
 */
export async function runMigrations(
  connectionString: string,
  migrationsFolder: string,
): Promise<void> {
  // One connection: the lock belongs to a session, and the migrations must run in it.
  const pool = new Pool({ connectionString, max: 1 });
  try {
    await pool.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await migrate(drizzle(pool), { migrationsFolder });
    } finally {
      await pool.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    }
  } finally {
    await pool.end();
  }
}
