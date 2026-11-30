import { PGlite } from "@electric-sql/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "./schema";
import { SCHEMA_SQL } from "./sql";

export type Db = PgliteDatabase<typeof schema>;

/**
 * PGlite: in memory without a dataDir, on disk with one. Neon (DATABASE_URL)
 * arrives in Plan 3, behind this same function.
 */
export async function createDb(opts: { dataDir?: string } = {}): Promise<Db> {
  const client = new PGlite(opts.dataDir);
  await client.exec(SCHEMA_SQL);
  return drizzle(client, { schema });
}
