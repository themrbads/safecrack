// Shared helpers: zod request validation as Hono middleware.
// Handlers read the parsed value with c.req.valid("json") / c.req.valid("query").
import { isAddress } from "@solana/kit";
import { validator } from "hono/validator";
import { z } from "zod";
import { ApiException } from "./errors";

function parse<S extends z.ZodType>(schema: S, value: unknown, what: string): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) {
    const issues = r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    throw new ApiException("bad_request", `Invalid ${what}`, issues);
  }
  return r.data;
}

export const jsonBody = <S extends z.ZodType>(schema: S) =>
  validator("json", (value) => parse(schema, value, "request body"));

export const queryParams = <S extends z.ZodType>(schema: S) =>
  validator("query", (value) => parse(schema, value, "query"));

/** Base58 Solana address (32-byte ed25519 public key). */
export const zAddress = z
  .string()
  .refine(isAddress, "not a Solana address")
  .meta({ description: "Base58 Solana address", example: "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti" });
