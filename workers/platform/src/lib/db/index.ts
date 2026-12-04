// Shared helpers: typed D1 access with Drizzle. Usage: const db = getDb(c.env); db.select()...
// Schema modules live in ./schema/<workstream>.ts; the SQL migrations in migrations/ are the
// source of truth and each schema module mirrors them (test/db.test.ts checks they agree).
import { drizzle } from "drizzle-orm/d1";
import type { Env } from "../env";
import * as schema from "./schema";

export const getDb = (env: Pick<Env, "DB">) => drizzle(env.DB, { schema });
export type Db = ReturnType<typeof getDb>;
export { schema };

/** Unix seconds, the time unit of every D1 column. */
export const nowSecs = () => Math.floor(Date.now() / 1000);
