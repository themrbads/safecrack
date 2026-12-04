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

export function openapiDocument(version: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of routes) {
    const op: Record<string, unknown> = { summary: r.summary, tags: r.tags };
    if (r.query) {
      op.parameters = Object.entries(r.query.shape).map(([name, s]) => ({
        name,
        in: "query",
        required: !(s as z.ZodType).safeParse(undefined).success,
        schema: schema(s as z.ZodType),
      }));
    }
    if (r.body) {
      op.requestBody = {
        required: true,
        content: { "application/json": { schema: schema(r.body) } },
      };
    }
    op.responses = {
      "200": {
        description: "OK",
        content: { "application/json": { schema: r.response ? schema(r.response) : {} } },
      },
      default: {
        description: "Error",
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
      },
    };
    if (r.auth) op.security = [{ session: [] }];
    paths[r.path] ??= {};
    (paths[r.path] as Record<string, unknown>)[r.method] = op;
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Safecrack API",
      version,
      description:
        "Safecrack platform API. Money, tickets and results live on the Solana program; this API reads the chain, relays ticket transactions and keeps off-chain app data.",
    },
    servers: [{ url: "/" }],
    paths,
    components: {
      schemas: { Error: errorSchema },
      securitySchemes: { session: { type: "apiKey", in: "cookie", name: "__Host-sc_session" } },
    },
  };
}
