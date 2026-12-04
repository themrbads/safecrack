// Ambient types for the two helpers the tests use from the Workers test pool.
declare module "cloudflare:test" {
  export const env: Cloudflare.Env;
  export function applyD1Migrations(
    db: D1Database,
    migrations: { name: string; queries: string[] }[],
    migrationsTableName?: string,
  ): Promise<void>;
}
