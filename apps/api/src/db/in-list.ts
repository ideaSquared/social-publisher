import { sql } from 'drizzle-orm';
import type { Column, SQL } from 'drizzle-orm';

/**
 * `column IN (...)` that binds ONE SQL variable however long the list is.
 *
 * Durable Object SQLite allows at most 100 bound variables per statement, so drizzle's
 * `inArray(column, ids)` fails with "too many SQL variables" once a list grows past that (seen in
 * production with a few hundred imported posts). The list goes as one JSON text and is read back
 * with `json_each`. Only strings and numbers are allowed in the list. Use drizzle's `inArray` for a subquery.
 * An empty list matches nothing, as with `inArray`.
 */
export function inList(column: Column | SQL, values: readonly (string | number)[]): SQL {
  return sql`${column} in (select value from json_each(${JSON.stringify(values)}))`;
}
