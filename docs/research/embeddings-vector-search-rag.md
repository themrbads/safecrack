# Embeddings, vector search and RAG: what they are and where Safecrack would use them

Written 2026-12-06 by workstream analytics-data. Tracker rows F7.5.06 (embeddings), F7.5.07 (vector databases), F7.5.08 (retrieval-augmented generation). Code today: [`searchPosts`](../../workers/platform/src/discussions/feed.ts) (the keyword search that an embedding search would sit beside). Code that lands with PR #48 and the ai-market-community session: `workers/platform/src/ai/gateway.ts` (`runAi`, the `embed` budget bucket), `packages/shared/src/ai.ts` (`AI_BUCKET_CAPS`, `AI_RATES`), `workers/platform/src/aicommunity/` (post search). Related notes that land with PR #48: `docs/research/ai-budget-free-tier.md`, `docs/research/workers-ai-tool-calling.md`. Decision record: [ADR 0023](../adr/0023-ai-gateway-budget-grounding.md) (lands with PR #48).

## The problem

Keyword search finds posts that contain your words. Search "my ticket didn't pay out" and a post titled "Why was my claim empty?" is missed, because they share no word. We want search that matches meaning. We also want to know when the other pattern people talk about, "give the AI some documents so it answers from them" (RAG), is the right tool. For the assistant it is not, and this note says why.

## What an embedding is

An **embedding** is a list of numbers that stands for the meaning of a piece of text. A small model reads the text and writes out the list. Texts that mean similar things get lists that point in similar directions.

The model we would use, `@cf/baai/bge-small-en-v1.5`, writes **384 numbers** for each text and reads at most **512 tokens** (a token is a word piece, roughly 3 to 4 letters of English). Every vector from the same model has the same length. You can't mix models: vectors from two models live in different "spaces".

### A tiny example with 3 numbers

Real vectors have 384 numbers. Pretend they have 3, so you can check the math by hand.

| Text | Vector (made up) |
|---|---|
| A: "how do I claim my ticket" | (0.9, 0.1, 0.2) |
| B: "claiming a winning ticket" | (0.8, 0.2, 0.1) |
| C: "SOL chart colours" | (0.1, 0.9, 0.3) |

A and B mean nearly the same, and their numbers look alike. C is about something else, and its numbers differ.

## Cosine similarity: how we compare two vectors

Cosine similarity measures the angle between two vectors. Same direction scores 1. Unrelated (at right angles) scores 0. Opposite scores -1. Cloudflare's index page describes the same scale.

The formula: multiply the numbers pairwise and add them (the "dot product"), then divide by the length of each vector.

- A and B: dot = 0.9x0.8 + 0.1x0.2 + 0.2x0.1 = 0.76. Lengths 0.927 and 0.831. Score = 0.76 / (0.927 x 0.831) = **0.987**. Very similar.
- A and C: dot = 0.9x0.1 + 0.1x0.9 + 0.2x0.3 = 0.24. Lengths 0.927 and 0.954. Score = 0.24 / (0.927 x 0.954) = **0.271**. Not similar.

So searching "how do I claim my ticket" ranks B far above C. Nobody wrote a rule for that. The model learned it from lots of text.

What the score is not: a probability, or a promise. 0.80 from one model can be a weak match and from another a strong one. We set a cut-off by looking at real results, not by guessing.

## What a vector database is, and what Vectorize is

A **vector database** stores vectors and answers one question fast: "which stored vectors are closest to this one?" That lookup is called a **nearest-neighbour search**. Comparing against every stored vector works for hundreds of posts, but gets slow for millions, so the database uses an index structure to skip most of them. The result is approximate, which is fine for search.

**Vectorize** is Cloudflare's vector database. It sits beside Workers, D1 and Workers AI. What each call does:

- `upsert(vectors)`: save vectors, each with an id, the numbers and optional small metadata. Writing an id that exists replaces it.
- `query(vector, { topK })`: return the `topK` closest ids with their scores.

Rules from the docs that shape our design:

- When you create an index you fix its **number of dimensions** and its **metric** (cosine, euclidean or dot-product). "The configuration of an index cannot be changed after creation." If we change the embedding model we make a new index and re-embed everything.
- The index only holds ids, vectors and metadata. The post text stays in D1. We look the text up by id after the search.

### Free limits (Cloudflare Vectorize pricing and limits pages, read 2026-12-06)

| Limit | Value | What it means for us |
|---|---|---|
| Stored vector dimensions | 5 million | 5,000,000 / 384 = about **13,000 vectors** at 384 dimensions |
| Queried vector dimensions | 30 million a month | See the calculation below |
| Indexes | 100 | We need 1 (`safecrack-posts`) |
| Dimensions per vector | up to 1,536 | We use 384 |
| `topK` | 50 with metadata, 100 without | We ask for 20 |
| Metadata per vector | 10 KiB | We store a few ids |
| Upsert batch | 1,000 per call via Workers | We send at most 10 a tick |

Queried dimensions: the pricing page's formula is `(queries + stored vectors) x dimensions`, and its worked example (30,000 queries plus 10,000 stored vectors at 768 dimensions gives 30,720,000) follows it. At 384 dimensions and 13,000 stored vectors, 30,000,000 / 384 = 78,125, so about **65,000 queries a month** (about 2,100 a day) fit. I take the example on the page at face value. I could not confirm the formula from a second place, so we should read the real usage on the dashboard after the first week and fix this number.

**Not verified:** the pricing page does not say whether the free plan needs a payment method. It says only that the free tier "will always include the ability to prototype and experiment". The Cloudflare RAG tutorial says "Vectorize access may require a plan". If creating the index asks for a card, we stop and write it in `docs/roadmap/HUMAN-NEEDED.md`, and search stays keyword-only. That is already the fallback in the brief.

## RAG, step by step

**RAG** (retrieval-augmented generation) means: find the pieces of text relevant to the question first, paste them into the prompt, then let the model write an answer from them. The idea comes from Lewis et al., 2020, who paired a language model with a lookup over documents. Cloudflare's tutorial follows the same shape.

1. **Prepare (once per document).** Split each document into **chunks**, embed each chunk, store the vector in Vectorize and the chunk text in D1 under the same id.
2. **Ask.** A user types a question.
3. **Embed the question** with the same model.
4. **Retrieve.** Query Vectorize with `topK` (say 5). Load those chunks from D1.
5. **Build the prompt.** System instructions, then the chunks marked as reference text, then the question.
6. **Generate.** The model writes an answer using the chunks. Ideally it cites which chunk.

Why people use it: the model's memory is frozen at training time and it can't know your private documents. RAG hands it the right pages at question time, and it can be updated by editing documents, with no retraining.

### Chunking

A model reads at most 512 tokens per embedding here, and one vector for a long page blurs many topics together. So long text is cut into chunks. Rules of thumb:

- Cut on natural edges (paragraph, heading), not in the middle of a sentence.
- 100 to 300 tokens per chunk is a common start. Smaller chunks match more precisely but lose context. Bigger ones are the opposite.
- Overlap neighbouring chunks a little (for example 20 tokens) so a sentence on the edge isn't cut off from its meaning.
- Keep the source id in the metadata so you can cite and so you can delete it when the source is deleted.

Safecrack's posts are short (a few lines), so one post is one chunk and chunking is a non-problem for now.

## When RAG is the wrong tool

RAG answers "what do the documents say?" It does not answer "what is the exact number?" Embedding search is fuzzy by nature. It returns what is close in meaning, not what is exactly right. Three things go wrong when you use it for numbers:

- It can return a chunk that sounds right and is out of date ("pot was 40 USDC" from last week).
- The model may copy the wrong number, or do arithmetic over chunks.
- There is nothing to check the answer against.

Safecrack's assistant answers "how did my SOL calls do this month?" and "what is in the pot?" Those are rows in D1 and accounts on chain. The assistant **calls tools** that run exact queries ([workers-ai-tool-calling.md](../research/workers-ai-tool-calling.md) lands with PR #48), and the server rejects any number in the answer that isn't in a tool result of that turn (ADR 0023, decision 5). That is stronger than RAG for this job: the facts come from the source of truth, with a source name and an "as of" time.

The rules and FAQ are 20 or so short items. Keyword matching against them costs 0 neurons and is good enough. An embedding call per question would spend neurons for no gain. The note `workers-ai-tool-calling.md` reaches the same conclusion.

| Question type | Right tool | Why |
|---|---|---|
| "How did my calls do this month?" | Tool call to the stats table | Exact numbers, per player |
| "What is a vault?" | FAQ keyword match | Fixed text, 0 neurons |
| "Find posts like this one" | Embedding search | Meaning, no exact answer exists |
| "What are people saying about the SOL 15 minute vault?" | Embedding search, then a cached digest | Many short texts, fuzzy |
| "Will SOL go up?" | Refuse | We explain what happened, not what will |

## Where Safecrack would use embeddings

The `embed` bucket in `AI_BUCKET_CAPS` is **500 neurons a day** (the smallest slice of the 10,000, see [ADR 0023](../adr/0023-ai-gateway-budget-grounding.md)). Two uses are planned in the [ai-market-community brief](../roadmap/briefs/ai-market-community.md), step 6:

1. **Search across discussions (F7.4.07).** Embed each new public post in batches of at most 10 per cron tick. Store in Vectorize with metadata `{ postId, scope, createdAt }`, no text and no wallet. To search, embed the question (1 call), take `topK` 20, **drop every id the viewer is not allowed to read** (private communities, blocked users, removed or held posts), then load the rows from D1. If Vectorize or the budget is down, fall back to today's keyword `searchPosts`.
2. **Related discussions and trending clusters (optional).** Show "similar posts" under a post, or group posts by topic. Only if the free limits allow.

Why only ids go in the index: a vector is derived from the text and I would not assume it hides it, and metadata is returned to anyone who can query. Keeping text and permissions in D1 means one place decides who sees what.

### Cost in neurons (calculated from the Workers AI pricing page, read 2026-12-06)

| Embedding model | Dimensions | Neurons per million input tokens |
|---|---|---|
| `@cf/baai/bge-small-en-v1.5` | 384 | 1,841 |
| `@cf/baai/bge-base-en-v1.5` | 768 | 6,058 |
| `@cf/baai/bge-large-en-v1.5` | not checked | 18,582 |
| `@cf/baai/bge-m3` | not checked | 1,075 |

The 384 for bge-small comes from its model page, and the 768 for bge-base from Cloudflare's index guide. I did not check the other sizes, so we read the model page before picking a different model.

Calculation for the `embed` bucket with `bge-small`:

- 500 neurons / 1,841 per million = about **271,000 tokens a day**.
- A post of about 80 tokens (two or three sentences) means about **3,400 posts a day**. Each post costs about 0.15 neurons.
- A search question costs the same as one short post, about 0.15 neurons. So search itself is nearly free. The bucket is spent on indexing new posts.

If Safecrack gets more than 3,400 new public posts a day, the rest wait until tomorrow (the job is safe to run twice, so it picks up where it left off). Cloudflare's rate limit for text embeddings is 3,000 requests a minute, far above what we use.

The bigger limit is Vectorize storage: **about 13,000 posts** at 384 dimensions. A rule that works: index only public, non-removed posts from the last 90 days, and delete old vectors by id. A larger model would shrink that (768 dimensions halves it to 6,500), which is why we pick the small one.

### Things that can go wrong (and what we do)

- **A post is deleted or turns private.** Delete its vector in the same job that changes the post, and filter by permission at query time anyway (a vector can outlive its post for a minute).
- **Poisoned content.** Someone can write posts built to rank first for many searches. Ranking is by similarity only, then the normal trending and moderation rules apply to the list. This is OWASP LLM08 (vector and embedding weaknesses), see [ai-security-data-privacy.md](ai-security-data-privacy.md).
- **Model retired.** Cloudflare retired 24 models on 2026-11-20. If the embedding model goes, the index is useless, because new vectors would live in a different space. Keep the model id in one constant, record it in the index name (for example `safecrack-posts-bge-small-v1`), and rebuild the index into a new one.
- **Index creation needs a card.** See above: fall back to keyword search.

## Alternatives

- **Keep keyword search only** (SQLite FTS5 in D1, already live). Free, exact, fast. Misses synonyms. This stays the fallback.
- **Tags and trending terms** (counting words per day): cheap, no model. Good for "what is trending", not for "find similar".
- **Store vectors in D1 and compare in code.** For 1,000 posts of 384 numbers each, you'd read about 400,000 numbers per search. That blows the 10 ms CPU limit of a free Worker request and burns D1 reads. A real vector index avoids that.
- **A bigger model or a hosted vector service.** More accurate, but costs neurons or money. The hard rule is $0.

## How it fits Safecrack

- The program and tools hold the facts. Embeddings are for **finding** text, never for **stating** facts.
- Everything goes through `runAi` with `bucket: "embed"`, so the 500-neuron cap, the 90% stop line and the kill switch (`AI_DISABLED`) apply. When the bucket is empty, search is keyword-only and the feature keeps working.
- Posts are untrusted text. If a digest or answer is made from retrieved posts, the text is wrapped, trimmed and treated as data, never instructions. See the injection section of [ai-security-data-privacy.md](ai-security-data-privacy.md).
- Heris learns from the "How it works" page (`/assistant/how-it-works`, analytics-data brief step 6). It shows one recorded question end to end. RAG does not appear in that trace, because the assistant doesn't use it. The page says so in one line.

## Sources (read 2026-12-06)

- Cloudflare Vectorize limits: https://developers.cloudflare.com/vectorize/platform/limits/
- Cloudflare Vectorize pricing (free allowances and the dimensions formula): https://developers.cloudflare.com/vectorize/platform/pricing/
- Cloudflare Vectorize, creating indexes (metrics, fixed configuration): https://developers.cloudflare.com/vectorize/best-practices/create-indexes/
- Cloudflare Vectorize, embeddings get-started (embed, upsert, query code): https://developers.cloudflare.com/vectorize/get-started/embeddings/
- Cloudflare Workers AI pricing (10,000 neurons a day, embedding prices): https://developers.cloudflare.com/workers-ai/platform/pricing/
- Cloudflare Workers AI limits (3,000 embedding requests a minute): https://developers.cloudflare.com/workers-ai/platform/limits/
- Model page, bge-small-en-v1.5 (384 dimensions, 512 input tokens): https://developers.cloudflare.com/workers-ai/models/bge-small-en-v1.5/
- Cloudflare tutorial, build a RAG app: https://developers.cloudflare.com/workers-ai/guides/tutorials/build-a-retrieval-augmented-generation-ai/
- Lewis et al., "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks", 2020: https://arxiv.org/abs/2005.11401
- OWASP Top 10 for LLM Applications (LLM08 Vector and Embedding Weaknesses): https://genai.owasp.org/llm-top-10/
