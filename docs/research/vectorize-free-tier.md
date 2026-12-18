# Vectorize on the free plan: search over discussions

Written 2026-12-06 by workstream ai-market-community. Code: `workers/platform/src/aicommunity/search.ts`. Decision: [ADR 0026](../adr/0026-ai-market-community.md).

## The problem

Keyword search (SQLite FTS over `posts`, already built by `discussions`) finds the words you typed. "Why did everyone lose last round?" will not match a post that says "that SOL spike killed the vault". Semantic search turns text into a vector (a list of numbers where similar meanings sit close together) and finds the nearest ones.

## How it works inside

1. An **embedding model** turns a sentence into a fixed-size vector. We use `@cf/baai/bge-small-en-v1.5`: **384 dimensions**, up to 512 input tokens, English, input is one string or an array of strings. Pooling default is `mean`; we keep the default and never mix pooling modes, because vectors made with different pooling are not comparable.
2. **Vectorize** stores vectors with an id and small metadata and answers "the K nearest to this vector" (cosine similarity).
3. We store `{postId, scope, createdAt}` as metadata only. The post text stays in D1. After a query we load the rows from D1, and drop any the viewer may not read (blocked author, removed, held, private community).

## Free plan limits (read 2026-12-06)

| Limit | Free |
|---|---|
| Stored vector dimensions | 5,000,000 |
| Queried vector dimensions a month | 30,000,000 |
| Indexes per account | 100 |
| Max dimensions per vector | 1,536 |
| Metadata per vector | 10 KiB |
| `topK` max with metadata | 50 (100 without) |
| Upsert batch (Workers) | 1,000 |

Cloudflare's own formula: queried dimensions = (queries + stored vectors) x dimensions, per month.

**What fits.** 5,000,000 / 384 = **13,020 vectors** stored. We cap the index at **10,000 vectors** (3.84 million dimensions, a margin for Cloudflare counting more than we do) and drop the oldest when over. Queried: 30,000,000 / 384 = 78,125 per month for (queries + stored). With 10,000 stored, that leaves about **68,000 searches a month, about 2,200 a day**. Our cap is 20 a day per player, and a global cap of 1,500 a day keeps us inside it.

**Embedding cost.** bge-small is 1,841 neurons per million input tokens. A 60-token post costs 0.11 neurons; 10 posts a tick cost about 1. The `embed` bucket (500 a day) embeds about 4,500 posts a day. A question costs about 0.02 neurons.

## Safety of the index

- **Deletion follows the post.** Removed, held, or deleted posts are deleted from Vectorize by the same job, and filtered at query time anyway (the index can lag).
- **Only public scopes are embedded.** A community post is embedded only when the community is public and live. Private communities and chat messages are never embedded.
- **No wallets, no text** in metadata.
- **Query text** is the user's question, embedded and thrown away; it is never stored.

## Free-plan checks

Vectorize on the Workers Free plan needs no card (pricing page: "prototype and experiment with Vectorize for free"). If creating the index ever fails for a billing reason, search stays on the keyword path (`searchPosts`). Creating the index needs `wrangler vectorize create safecrack-posts --dimensions=384 --metric=cosine` with Safecrack's own login: it is listed in HUMAN-NEEDED.md, and the code treats a missing binding as "keyword only".

## Alternatives

- **FTS only.** Free, exact, no moving parts. It stays as the fallback.
- **Embed in D1 as blobs and compare in the Worker.** 10,000 x 384 floats is 15 MB to scan: far over 10 ms CPU.
- **Bigger model (bge-base, 768 dimensions).** Better recall, half the posts (6,500) for the same dimension budget. Not worth it for short posts.

## Sources (read 2026-12-06)

- https://developers.cloudflare.com/vectorize/platform/pricing/
- https://developers.cloudflare.com/vectorize/platform/limits/
- https://developers.cloudflare.com/workers-ai/models/bge-small-en-v1.5/
- https://developers.cloudflare.com/workers-ai/platform/pricing/
