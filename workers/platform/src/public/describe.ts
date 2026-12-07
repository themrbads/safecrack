// Owned by workstream: public-api. OpenAPI entry for a public route (tag `public`).
import type { z } from "zod";
import { describeRoute } from "../lib/openapi";
import type { publicRoute } from "./auth";

/** Describe a public route. `example` is required: embed-portal shows it next to the route. */
export function describePublic(doc: {
  path: string;
  summary: string;
  description?: string;
  scope: Parameters<typeof publicRoute>[0]["scope"];
  anonymous?: boolean;
  query?: z.ZodObject;
  contentTypes?: string[];
  response: z.ZodType;
  example: unknown;
}): void {
  describeRoute({
    method: "get",
    path: `/api/v1/public${doc.path.replace(/:(\w+)/g, "{$1}")}`,
    summary: doc.summary,
    description: doc.description,
    tags: ["public"],
    query: doc.query,
    contentTypes: doc.contentTypes,
    response: doc.response,
    example: doc.example,
    publicApi: { scope: doc.scope, anonymous: doc.anonymous },
  });
}
