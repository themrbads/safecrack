// Owned by workstream: public-api. What apiKeyAuth puts on the Hono context.
import type { PublicScope, RouteGroup, Tier } from "@safecrack/shared/public-api";
import type { AppBindings } from "../lib/env";

export interface AuthedKey {
  id: string;
  developer: string;
  kind: "live" | "test";
  /** "sk_live_AbCd1234": safe to log and echo. */
  prefix: string;
  scopes: PublicScope[];
  tier: Tier;
  /** Unix seconds. In the future while a rotated key is in its grace period. */
  revokedAt: number | null;
}

export interface PublicVariables {
  /** Set when the call carried a valid key. Anonymous calls leave it undefined. */
  apiKey?: AuthedKey;
  /** True for sk_test_ keys: answer from fixtures and read nothing from D1. */
  sandbox?: boolean;
  /** Set by publicRoute so handlers and serializers know the route group. */
  routeGroup?: RouteGroup;
}

export type PublicBindings = {
  Bindings: AppBindings["Bindings"];
  Variables: AppBindings["Variables"] & PublicVariables;
};
