// The list of every route the Worker serves, read from the router itself (not from the OpenAPI
// document, which only has routes someone described). Used by the authz matrix and the
// rate-limit table so a new route can't slip past either.
import { routes } from "../../src/routes";

export interface RouteRef {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Router path as registered, e.g. /posts/:id. */
  path: string;
  /** The path with its regex constraints intact, e.g. /events/:id{[0-9]+}. */
  raw: string;
  key: string;
}

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

export function inventory(): RouteRef[] {
  const seen = new Set<string>();
  const out: RouteRef[] = [];
  for (const r of routes.routes) {
    if (!METHODS.has(r.method)) continue;
    const path = r.path.replace(/\{[^}]*\}/g, "");
    const key = `${r.method} ${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ method: r.method as RouteRef["method"], path, raw: r.path, key });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/** /posts/:id -> /api/v1/posts/x1 */
export const concrete = (path: string, value = "x1") =>
  `/api/v1${path
    .replace(/:[A-Za-z]+\{\[0-9\]\+\}/g, "1") // numeric ids must look numeric to match the route
    .replace(/\{[^}]*\}/g, "")
    .replace(/:[A-Za-z]+/g, value)}`;

export const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);
