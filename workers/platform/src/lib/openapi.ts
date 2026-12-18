// Shared helpers: OpenAPI 3.1 document built from the same zod schemas that validate requests.
// Every router describes its routes with describeRoute() next to the handler; the document is
// served at GET /api/v1/openapi.json. Zod 4 converts schemas itself (z.toJSONSchema).
import { z } from "zod";

export interface RouteDoc {
  method: "get" | "post" | "put" | "patch" | "delete";
  /** Full path, OpenAPI style: /api/v1/game/state, /api/v1/x/{id}. */
  path: string;
  summary: string;
  tags: string[];
  body?: z.ZodType;
  query?: z.ZodObject;
  response?: z.ZodType;
  /** Needs the session cookie (requireSession). */
  auth?: boolean;
  /** Longer text under the summary (public API routes). */
  description?: string;
  /** Non-JSON 200 content types (CSV, JSON lines): the example is then a string sample. */
  contentTypes?: string[];
  /** An example 200 response body (public API routes have one each). */
  example?: unknown;
  /** Public API route: needs an API key (Bearer or X-API-Key), or none when `anonymous`. */
  publicApi?: { scope: string | null; anonymous?: boolean };
}

const routes: RouteDoc[] = [];

export function describeRoute(doc: RouteDoc): void {
  routes.push(doc);
}

const schema = (s: z.ZodType) => z.toJSONSchema(s, { io: "input", unrepresentable: "any" });

const errorSchema = {
  type: "object",
  properties: {
    error: {
      type: "object",
      properties: {
        code: { type: "string" },
        message: { type: "string" },
        details: {},
        requestId: { type: "string" },
      },
      required: ["code", "message"],
    },
  },
  required: ["error"],
};

export interface OpenapiOptions {
  /** Only routes with one of these tags (the public API document uses ["public", "developer"]). */
  tags?: string[];
  title?: string;
  description?: string;
}

export function openapiDocument(
  version: string,
  opts: OpenapiOptions = {},
): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of routes) {
    if (opts.tags && !r.tags.some((t) => opts.tags?.includes(t))) continue;
    const op: Record<string, unknown> = { summary: r.summary, tags: r.tags };
    if (r.description) op.description = r.description;
    // OpenAPI requires every {placeholder} in the path to be declared as a path parameter.
    const pathParams = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: { type: "string" },
    }));
    const queryParams = r.query
      ? Object.entries(r.query.shape).map(([name, s]) => ({
          name,
          in: "query",
          required: !(s as z.ZodType).safeParse(undefined).success,
          schema: schema(s as z.ZodType),
        }))
      : [];
    if (pathParams.length || queryParams.length) op.parameters = [...pathParams, ...queryParams];
    if (r.body) {
      op.requestBody = {
        required: true,
        content: { "application/json": { schema: schema(r.body) } },
      };
    }
    op.responses = {
      "200": {
        description: "OK",
        content: Object.fromEntries(
          (r.contentTypes ?? ["application/json"]).map((type) => [
            type,
            {
              schema: r.contentTypes ? { type: "string" } : r.response ? schema(r.response) : {},
              ...(r.example === undefined ? {} : { example: r.example }),
            },
          ]),
        ),
      },
      default: {
        description: "Error",
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
      },
    };
    if (r.auth) op.security = [{ session: [] }];
    if (r.publicApi) {
      op.security = [{ bearer: [] }, { apiKeyHeader: [] }, ...(r.publicApi.anonymous ? [{}] : [])];
      if (r.publicApi.scope) op["x-required-scope"] = r.publicApi.scope;
    }
    paths[r.path] ??= {};
    (paths[r.path] as Record<string, unknown>)[r.method] = op;
  }
  return {
    openapi: "3.1.0",
    info: {
      title: opts.title ?? "Safecrack API",
      version,
      description:
        opts.description ??
        "Safecrack platform API. Money, tickets and results live on the Solana program; this API reads the chain, relays ticket transactions and keeps off-chain app data.",
    },
    servers: [{ url: "/" }],
    paths,
    components: {
      schemas: { Error: errorSchema },
      securitySchemes: {
        session: { type: "apiKey", in: "cookie", name: "__Host-sc_session" },
        bearer: {
          type: "http",
          scheme: "bearer",
          description: "Authorization: Bearer sk_live_...",
        },
        apiKeyHeader: { type: "apiKey", in: "header", name: "X-API-Key" },
      },
    },
  };
}
