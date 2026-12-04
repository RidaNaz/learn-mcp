# Step 08 notes: Search by meaning with pgvector

**Live MCP URL:** `https://learn-mcp-step-08.ridanaz.workers.dev/mcp`

Deployed 4 Dec 2026 (version `cca98879`, after the new secret was set). Before and during the deploy:
- migrations 0011 (policy search) and 0012 (HNSW indexes) ran cleanly on both live databases: `step-08` in `learn-mcp` (shared) and `step-08` in `learn-mcp-enterprise` (dedicated);
- `npm run embed:prod` loaded, with bge-m3:
  - Rida Naz's company (shared): `policies/company-a`, 16 passages, and 17 product descriptions;
  - Minahil Naz's company (dedicated): `policies/company-b`, 14 passages, and 17 product descriptions;
  - the demo company's 17 product descriptions in both databases;
- Hurriya Naz's company has **no policies loaded**, on purpose: it shows the "no sales policies loaded" answer;
- the temporary `.env.production` used for all this was deleted afterwards;
- a new `BETTER_AUTH_SECRET` was set as a Worker secret, not reused from step 07.

The Worker reaches Workers AI through its `AI` binding and holds no API token. Both Hyperdrive configs connect as `app_rw` with caching off. Live checks:
- `/mcp` without a token returns 401 with `WWW-Authenticate`;
- the protected-resource and auth-server metadata and `/sign-in` return 200;
- CIMD is advertised.

## What I built

Stockroom's reps can now ask about their company's sales policies in their own words and get the rule back, cited, or a plain "the policies don't cover that".

- **`search_sales_policy`** (read-only). It embeds the question with bge-m3 and returns up to 3 passages of the caller's company, each with its citation ("Discounts, rule 1") and similarity. If no passage reaches the threshold it **abstains**: no passages, and a message telling the model not to guess.
- **`find_products`** (read-only). It searches the catalog by the meaning of the description **and** by sizes or codes in the product name ("750ml", "1.5L"), merged by reciprocal rank fusion. It abstains when nothing matches.
- **`add_policy_document`** (admins only, destructive, idempotent). It splits a document into one passage per numbered rule, embeds them, and replaces the previous version in one transaction.
- **`npm run embed`** loads `policies/<set>/*.md` and the product descriptions for a company. **`npm run eval:retrieval`** runs the question set. **`npm run db:explain`** shows whether a search uses the vector index.

Tables (migration 0011): `policy_documents` and `policy_passages`, with `org_id` in every row and every key, forced row-level security (`USING` and `WITH CHECK`), and `vector(1024)` embeddings stored in the **same row** as `org_id`. `products` gained `description`, `description_embedding` and `description_model`. Migration 0012 adds the HNSW indexes.

## Choices and why

- **One passage per numbered rule.** The rule number is the citation, so an answer can always point to "Returns, rule 3". Splitting by length would cut rules in half and leave nothing to cite.
- **The model is stored with every vector** (`embedding_model`). Vectors from two models can't be compared, so a search uses only rows from its own model. If the rows came from another model, the tool asks an admin to re-load them rather than return meaningless scores.
- **Cite or abstain.** The nearest passage always exists, even for "what's the weather?", so a result counts only above the threshold.
- **A deterministic test embedder** (`test-hash-v1`: word hashing plus a small synonym map, no network) runs the tests and CI without Cloudflare credentials. The real model runs in the Worker and in `npm run eval:retrieval`.

## Retrieval: the question set

`evals/retrieval.json` has 12 questions, 6 per company: 5 the policies answer (each with its expected document and rule) and 1 off-topic question that must abstain.

| Model | Found in top 3 | Correct abstentions | Threshold (policy / product) |
| --- | --- | --- | --- |
| `@cf/baai/bge-m3` (real) | **10 / 10**, all at rank 1 | **2 / 2** | **0.55** / 0.5 |
| `test-hash-v1` (CI) | 9 / 10 (misses a2) | 2 / 2 | 0.15 / 0.12 |

**Why 0.55:** with bge-m3 the expected passages scored 0.633 to 0.826 and the off-topic questions' best passage 0.411 to 0.451. The sweep kept 10/10 and 2/2 anywhere from 0.50 to 0.60, so 0.55 sits in the middle of that gap: 0.10 above the off-topic questions and 0.08 below the weakest real answer.

**CI:** `.github/workflows/step-08-retrieval.yml` type-checks and runs `npm run eval:retrieval -- --test --check` on every change to this step. `--check` fails the build if either number drops below `evals/baseline.json`. I tested the gate: an artificial drop exits with 1, and the real baseline exits with 0. I recorded the test embedder's 9/10 as it is, rather than tuning the stand-in to hide its miss.

## Search by words beside search by meaning

Three product questions with a size or code (dev branch, bge-m3, product threshold 0.5):

| Question | Meaning only | Words only | Hybrid |
| --- | --- | --- | --- |
| Do we have anything in 750ml? | missed | Dishwashing liquid 750ml | Dishwashing liquid 750ml |
| Is the 1.5L 6-pack in stock? | missed (0.456, under 0.5) | Mineral water 1.5L (6-pack) | Mineral water 1.5L (6-pack) |
| What's the price of the 5L can? | Cooking oil 5L | Cooking oil 5L | Cooking oil 5L |
| **Answered** | **1 / 3** | 3 / 3 | **3 / 3** |

A size isn't a meaning, so embeddings miss it. Hybrid search answered all three and kept the meaning questions working, so I added it to `find_products`. Each product says how it was found (`matched_by`: meaning, words or both), and a tie goes to the product whose name has the size.

## Indexes and EXPLAIN

`npm run db:explain` runs the server's real search query (`SEARCH_SQL.policy`) under `EXPLAIN ANALYZE`, on the dev branch, inside one transaction that is rolled back. It adds a synthetic company with 10,000 random-vector passages to show the difference. Measured on 4 Dec 2026:

| Situation | Plan | Time |
| --- | --- | --- |
| Today: 16 passages | Seq Scan, then Sort by distance | 0.2 ms |
| 10,000 passages in one company, no vector index | read all 10,000 (primary key), then Sort | 55 to 60 ms |
| The same, with HNSW | **Index Scan using `policy_passages_embedding_hnsw`** | 1.6 to 2.3 ms (first search, cold cache: 86 to 288 ms) |
| A small company beside the big one, with HNSW | primary key (`org_id` first), then Sort | 0.2 to 0.3 ms |

What this shows:
- **At today's size the index doesn't matter.** With a dozen passages a company, the planner rightly ignores it: an exact search is instant.
- **It starts to matter at thousands of passages per company.** At 10,000, an exact search is about 30 times slower than HNSW, and it grows with every row.
- **The company filter comes first.** The primary key starts with `org_id`, so a small company's search reads only its own rows and sorts them exactly. The planner picked HNSW only when one company was most of the table. I checked companies of 50, 200, 1,000, 2,000 and 4,000 passages beside the 10,000: every one used the primary key and found all 3 results. So the approximate index never dropped a company's rows after the filter. If it ever did, pgvector 0.8's `hnsw.iterative_scan` keeps the index searching.
- **HNSW is approximate**, which is one more reason the question set runs in CI.

Migration 0012 adds HNSW indexes (`vector_cosine_ops`, to match `<=>`) on `policy_passages.embedding` and `products.description_embedding`. It ran on both dev branches; building it over 10,000 passages took about 13 seconds.

## Cost per 1,000 passages

**Storage** (measured by `db:explain`): the table takes about **5.6 MB** per 1,000 passages and the HNSW index about **7.8 MB**, so about **13.4 MB** in total. The vectors alone are 4 MB (1,024 numbers × 4 bytes × 1,000); the rest is Postgres page and TOAST overhead and the index graph.
- Neon Free: 1 GB per project, so roughly **75,000 passages** before anything else is stored.
- Neon Launch: $0.35 per GB-month, so about **$0.005 a month** per 1,000 passages.

**Embedding with Workers AI** (bge-m3: $0.012 per million input tokens, 1,075 neurons per million tokens, 10,000 free neurons a day; [pricing page](https://developers.cloudflare.com/workers-ai/platform/pricing/), checked 4 Dec 2026):

| | Tokens per 1,000 passages | Neurons | Cost |
| --- | --- | --- | --- |
| My rules (76 characters on average, about 25 tokens) | about 25,000 | about 27 | about $0.0003 |
| Long passages (the 1,000-character limit, about 250 tokens) | about 250,000 | about 270 | about $0.003 |

Embedding is paid **once per load** (again only when a document is replaced), so 1,000 passages fit easily in the free daily neurons. Each question is also embedded (about 15 tokens, so about 16 neurons per 1,000 questions). The free allocation covers hundreds of thousands of questions a day, but it is shared with all Workers AI use on the account.

## How to run

```powershell
npm ci
# One-time: .env holds the owner URLs of both dev branches and the Workers AI
# account id and token (see .env.example)
npm run db:migrate        # every tenant database, 0001-0012 (pgvector tables, HNSW)
npm run db:app-url        # app_rw passwords, local Hyperdrive URLs into .env
npm run auth:migrate:local
npm run embed -- --org <orgId> --policies company-a   # a company's policies as passages, with bge-m3
npm run embed -- --demo                               # the demo company's product descriptions
npm test                  # both dev databases; uses the test embedder (EMBEDDINGS=test), no network
npm run eval:retrieval    # the question set with bge-m3 (found in the top three, abstentions)
npm run eval:retrieval -- --test --check   # what CI runs: the test embedder, fails on a drop
npm run db:explain        # EXPLAIN ANALYZE with and without the HNSW index
npm run dev
```

## Tests

**299 tests, 299 passing**, against the shared and dedicated `step-08-dev` branches (4 Dec 2026). The retrieval check `eval:retrieval --test --check` passes.

New in this step:

| File | What it proves |
| --- | --- |
| `embed.test.ts` | Vectors are checked (count, 1,024 numbers, finite); the test embedder is deterministic and never returns a zero vector; the right embedder is chosen. |
| `search.test.ts` | Own-words questions find the right rule in the top 3 with its citation; off-topic questions abstain; a company with no policies abstains; another model's rows give a clear error; product search by meaning and by sizes or codes. |
| `documents.test.ts` | An admin adds and replaces a document (version 2, no leftover rules); a member is refused; the same document id in another company is untouched; bad input is refused. |
| `database.test.ts` | Forced row-level security on the policy tables, 1,024-number vectors only, refused moves and TRUNCATE, and both HNSW indexes on cosine distance. |
| `tenancy/cross-tenant.test.ts` | **Tenant isolation:** company B asking with company A's rule word for word finds only B's own passages, the same question gets each company its own rule, and `add_policy_document` never touches the other company. |

**Planted bug** (then removed): I took `org_id = $1` out of the search query. The query check failed, so the suite catches a search that forgets its company.

## Client testing

Tested on 4 Dec 2026 against the live server in **claude.ai** (Sonnet 5.5) and **ChatGPT** (the step 08 app, OAuth), one chat per user. I checked every cited rule against `policies/`.

| Screenshot | Client | User and company | Question | What it shows |
| --- | --- | --- | --- | --- |
| [claude.png](claude.png) | Claude | Rida, Rida Naz's company (shared, company A policies) | Can I give a new shop 8% off their first order? Check our sales policy and cite the rule. Then: What's the best way to market our products on Instagram? Answer only from our sales policies. | **A cited answer:** yes, at most 10% off the first three orders (**Discounts, rule 1**), plus pay in full before delivery (Credit terms, rule 2). **An abstention:** "Your sales policies don't cover Instagram marketing", with no made-up rule |
| [claude-2.png](claude-2.png) | Claude | Rida, Rida Naz's company | Do we sell anything for washing dishes? And anything in a 1.5L size? | Two `find_products` calls: **Dishwashing liquid 750ml** (PKR 390), found by meaning, and **Mineral water 1.5L (6-pack)** (PKR 540), found by the size in its name (hybrid search) |
| [claude-3.png](claude-3.png) | Claude | Minahil, Minahil Naz's company (dedicated, company B policies) | Can I give a new shop 8% off their first order? Check our sales policy and cite the rule. | **The same question, her company's own rule:** no, at most 5% off the first order only (**Discounts, rule 1**); 8% only for bulk orders of PKR 1,000,000 or more with the owner's approval (Discounts, rule 4). Rida got 10% |
| [claude-4.png](claude-4.png) | Claude | Minahil, Minahil Naz's company | How many days do our customers get to pay an invoice? | **15 days**, for customers with at least six months of orders (**Credit terms, rule 1**), plus rules 4 and 5. Company A's rule says 30 days |
| [chatgpt.png](chatgpt.png) | ChatGPT | Minahil, Minahil Naz's company (dedicated) | Can I give a new shop 8% off their first order? Check our sales policy and cite the rule. | No, maximum 5% (**Discounts, Rule 1**), and the bulk-order exception (Discounts, Rule 4) |
| [chatgpt-2.png](chatgpt-2.png) | ChatGPT | (continued) | (the end of that answer) How many days do our customers get to pay an invoice? | The recommendation (5% allowed, 8% not), then **15 days** with six months of orders (**Credit terms, Rules 1 and 4**) |
| [chatgpt-3.png](chatgpt-3.png) | ChatGPT | Hurriya, Hurriya Naz's company (shared, **no policies loaded**) | What is our discount rule for new customers? | **An abstention:** the policies haven't been uploaded, so no rule can be verified, and a company admin can add them. Rida's company, in the same shared database, has a discount rule: it was not shown to Hurriya |

**What I learned from the clients:**
- **The same question gets each company its own rule.** "8% off a new shop" is yes for Rida's company (10% limit) and no for Minahil's (5% limit), in both Claude and ChatGPT. Hurriya's company shares Rida's database but saw no rule at all.
- **Both clients cited the rule** in the "Document, rule N" form the tool's message asks for, and quoted the passage.
- **Both clients added nearby rules** (credit terms, the bulk-order exception) from the top three passages. That's useful, and every extra rule was cited too.

## Project defence

<!-- Milestone step: add the link to your defence video here. -->

## Reflection

- **What I learned:** Search by meaning needs a measured threshold and the courage to abstain. A question set in CI is what proves the threshold.
- **What was hard and how I got past it:** Choosing the threshold, and size questions like "750ml" that embeddings missed. A threshold sweep and hybrid search, with the question set as proof, solved both.
- **What I will learn next on my own:** Reranking and better chunking for longer documents.
