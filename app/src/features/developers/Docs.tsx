import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Badge, EmptyState, ErrorState, Input, List, ListRow, Section, Skeleton, SkeletonGroup, Stack } from "../../components/ui";
import { API } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export interface Operation {
  method: string;
  path: string;
  summary: string;
  tag: string;
  needsKey: boolean;
}

interface Spec {
  paths?: Record<string, Record<string, { summary?: unknown; tags?: unknown; security?: unknown }>>;
}

const METHODS = ["get", "post", "put", "patch", "delete"];

/** The calls in an OpenAPI document, as a flat list. Anything that is not text is dropped. */
export function operationsOf(spec: unknown): Operation[] {
  const paths = (spec as Spec | null)?.paths;
  if (!paths || typeof paths !== "object") return [];
  const out: Operation[] = [];
  for (const [path, item] of Object.entries(paths)) {
    if (!item || typeof item !== "object") continue;
    for (const method of METHODS) {
      const op = item[method];
      if (!op || typeof op !== "object") continue;
      const tag = Array.isArray(op.tags) && typeof op.tags[0] === "string" ? op.tags[0] : "other";
      out.push({
        method,
        path,
        summary: typeof op.summary === "string" ? op.summary : "",
        tag,
        needsKey: Array.isArray(op.security) && op.security.length > 0,
      });
    }
  }
  return out.sort((a, b) => a.tag.localeCompare(b.tag) || a.path.localeCompare(b.path));
}

class NotLive extends Error {}

async function loadSpec(): Promise<Operation[]> {
  const base = accountBase(API);
  if (!base) throw new NotLive();
  const r = await fetch(`${base}/public/openapi.json`).catch(() => null);
  if (!r) throw new Error("offline");
  if (r.status === 404) throw new NotLive();
  if (!r.ok) throw new Error(`status ${r.status}`);
  return operationsOf(await r.json());
}

/** Every public call, read from the server's own OpenAPI document so this page cannot drift from it. */
export function Docs() {
  const spec = useQuery({ queryKey: ["developer", "openapi"], queryFn: loadSpec, retry: false, staleTime: 300_000 });
  const [q, setQ] = useState("");

  if (spec.isPending)
    return (
      <SkeletonGroup label="Loading the API reference">
        <Skeleton h={40} block />
        <Skeleton h={56} block />
        <Skeleton h={56} block />
      </SkeletonGroup>
    );
  if (spec.error instanceof NotLive)
    return (
      <EmptyState icon="Info" title="The public API is not switched on yet">
        This list appears here the moment it is. The widget builder and limits work already.
      </EmptyState>
    );
  if (spec.isError)
    return (
      <ErrorState title="Couldn't load the API reference" onRetry={() => spec.refetch()}>
        Check your connection and try again.
      </ErrorState>
    );

  const needle = q.trim().toLowerCase();
  const shown = spec.data.filter((o) => !needle || `${o.path} ${o.summary} ${o.tag}`.toLowerCase().includes(needle));
  return (
    <Section title="API reference" description="Every call, with the key rule. Send keys as Authorization: Bearer sk_...">
      <Stack gap={4}>
        <Input type="search" aria-label="Search calls" placeholder="Search calls" value={q} onChange={(e) => setQ(e.target.value)} />
        {shown.length === 0 ? (
          <EmptyState compact icon="Search" title="No call matches">
            Try a shorter word.
          </EmptyState>
        ) : (
          <List label="Calls">
            {shown.map((o) => (
              <ListRow
                key={`${o.method} ${o.path}`}
                leading={<span className="dev-method">{o.method}</span>}
                title={<span className="dev-path">{o.path}</span>}
                meta={o.summary || o.tag}
                trailing={<Badge tone={o.needsKey ? "outline" : "neutral"}>{o.needsKey ? "key" : "open"}</Badge>}
              />
            ))}
          </List>
        )}
      </Stack>
    </Section>
  );
}
