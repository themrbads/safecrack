// Turning what the chain or the RPC said into what the crank does next (brief 4, ADR 0022).
//   done      the effect already happened (settled, closed, opened): count it as success
//   wait      not yet (price not valid, round not ended): try again inside the window, never an alert
//   blockhash expired or unknown: rebuild with a fresh blockhash and resend
//   backoff   every endpoint refused (429/403/5xx/timeout): wait, jitter, retry
//   fatal     the ops wallet cannot pay or the config is wrong: stop this step, no retry storm, raise an alert
//   failed    anything else: counted, retried by the step policy
import { RpcError, RpcUnavailable } from "@safecrack/shared/rpc-failover";
import idl from "../../../../idl/safecrack.json";

export type ErrorClass = "done" | "wait" | "blockhash" | "backoff" | "fatal" | "failed";

export interface Classified {
  kind: ErrorClass;
  /** Short and secret-free: a program error name or an RPC code. */
  code: string;
}

const NAMES = new Map<number, string>(idl.errors.map((e) => [e.code, e.name]));

/** Program errors that mean "someone (or an earlier try) already did this". */
const DONE = new Set(["RoundNotOpen", "RoundIdTooLow", "ResultAlreadySet", "AlreadyLinked"]);
/** Program errors that only mean "not yet". */
const WAIT = new Set([
  "NoValidPrice",
  "RoundNotEnded",
  "RoundNotFinished",
  "PricesMissing",
  "CannotVoidYet",
  "PreviousRoundOpen",
  "RoundLocked",
  "RoundAlreadyLocked",
  "RoundTooFarAhead",
]);

/** The Anchor error name from a failed simulation or transaction, if any. */
export function programErrorName(e: unknown): string | null {
  if (!(e instanceof RpcError)) return null;
  const data = e.data as { logs?: string[]; err?: unknown } | undefined;
  const line = data?.logs?.find((l) => l.includes("Error Code:"));
  const m = line?.match(/Error Code: (\w+)/);
  if (m?.[1]) return m[1];
  const custom = (data?.err as { InstructionError?: [number, { Custom?: number }] } | undefined)
    ?.InstructionError?.[1]?.Custom;
  return custom !== undefined ? (NAMES.get(custom) ?? `Custom${custom}`) : null;
}

export function classify(e: unknown): Classified {
  if (e instanceof RpcUnavailable) return { kind: "backoff", code: "rpc_unavailable" };
  if (e instanceof RpcError) {
    const name = programErrorName(e);
    if (name) {
      if (DONE.has(name)) return { kind: "done", code: name };
      if (WAIT.has(name)) return { kind: "wait", code: name };
      return { kind: "failed", code: name };
    }
    const text = `${e.message} ${JSON.stringify(e.data ?? "")}`;
    if (/already in use/i.test(text)) return { kind: "done", code: "already_exists" };
    if (/blockhash not found|BlockhashNotFound|block height exceeded/i.test(text))
      return { kind: "blockhash", code: "blockhash_expired" };
    if (
      /insufficient (funds|lamports)|InsufficientFunds|no record of a prior credit|AccountNotFound/i.test(
        text,
      )
    )
      return { kind: "fatal", code: "low_balance" };
    return { kind: "failed", code: `rpc_${e.code}` };
  }
  if (e instanceof ConfigError) return { kind: "fatal", code: "bad_config" };
  if (e instanceof BlockhashExpired) return { kind: "blockhash", code: "blockhash_expired" };
  return { kind: "failed", code: e instanceof Error ? e.name : "unknown" };
}

/** A setup mistake (no key, bad secret, no endpoint): never retried, always alerted. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/** The transaction was sent but its blockhash expired before it landed. Safe to rebuild and resend. */
export class BlockhashExpired extends Error {
  constructor() {
    super("blockhash expired before the transaction landed");
    this.name = "BlockhashExpired";
  }
}

/** The single-writer guard refused: another signer touched the ops wallet very recently. */
export class OtherCrankActive extends Error {
  constructor(readonly lastSeenAt: number) {
    super("a transaction from the ops key that this Worker did not send landed recently");
    this.name = "OtherCrankActive";
  }
}
