# Step 04: Authorization with Better Auth and D1 — My Notes

**Live `/mcp` URL:** https://learn-mcp-step-04.ridanaz.workers.dev/mcp

Deployed 3 December 2026 (version `c8f28bc3`). Live checks after deploying:
- `/mcp` without a token → 401 with the discovery header.
- Both metadata documents served (CIMD supported, DCR registration endpoint, only user grants).
- All pages answer, and the signing keys are published at `/api/auth/jwks`.
- **CIMD works on Workers:** an authorize request using Claude's client ID URL (`https://claude.ai/oauth/mcp-oauth-client-metadata`) made my server fetch and store Claude's metadata document, then send the request on to `/sign-in`.

Its own Worker (`learn-mcp-step-04`), with its own KV namespace (`notes-step-04`) and its own D1 database (`auth-step-04`), so steps 01–03 stay live and untouched.

**Project defence video:** *(link added after recording)*

## What I built

The step 03 notes server, now behind sign-in. **One Worker is both the authorization server and the MCP server:**

| Path | What it is |
| --- | --- |
| `/mcp` | The MCP server (the *protected resource*). Every request needs a valid access token |
| `/.well-known/oauth-protected-resource` | Tells clients which auth server protects `/mcp` (RFC 9728) |
| `/.well-known/oauth-authorization-server` | The auth server's endpoints, and that it supports CIMD and DCR (RFC 8414) |
| `/api/auth/*` | Better Auth: sign-up/in, OAuth authorize, token, register, JWKS, companies and invites |
| `/sign-in`, `/select-company`, `/consent` | The pages you see while connecting from Claude or ChatGPT |
| `/company`, `/invite/<id>` | Admins see members and create invite links; invitees join |

- **Companies and roles** (Better Auth's organization plugin). Every user belongs to a company with a role, `admin` or `member`. The first sign-up creates a personal company ("Amna's company") with that user as admin.
- **Notes are per company and per user.** KV keys are `org:<orgId>:user:<userId>:note:<noteId>`, and listing reads only that prefix.
- **New admin-only tool `list_company_members`.** A member gets: *"Forbidden: only company admins can list members, and your role in this company is 'member'."*
- **Carried forward with no regressions:** the four notes tools, the server-side delete confirmation (form or two-call fallback), `note://{id}` resources, the `summarize_notes` prompt and the list-changed signal. All 20 step 03 tests still pass, now as a signed-in user.

## How a request becomes "who is calling"

1. Claude or ChatGPT calls `/mcp` without a token and gets **401** with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`.
2. It reads both metadata documents, registers, and opens the authorize URL with PKCE and `resource=…/mcp`.
3. I sign in on `/sign-in`. If I belong to several companies, `/select-company` asks which one this connection is for. Then `/consent` asks me to allow it.
4. The token endpoint issues a **JWT access token**: `aud` = my `/mcp` URL, `sub` = my user ID, `org` = the company I chose, `azp` = the client. It lives one hour, with refresh tokens.
5. On **every** `/mcp` request:
   - `requireMcpAuth` checks the signature (my own keys), issuer, audience, expiry and `azp`.
   - `resolveTenant` reads the user and company **only from the verified token**, then looks up the membership in D1 to get the **current** role.
   - Then the MCP server is built for that one `{ userId, orgId, role }`.

**The tenant-isolation decision I'd defend:** the company comes only from the signed token, chosen when connecting. No tool takes a company or user ID. The role is re-checked in D1 on every request, never trusted from the token. So:
- a demoted admin loses the admin tool on their very next call;
- a removed member gets **403** with the same token;
- changing `org` inside a token breaks its signature (**401**).

There's a test for each.

## Client registration: which one do Claude and ChatGPT use?

My auth server offers both:

- **Client ID Metadata Documents (CIMD)**, preferred in the 2026-07-28 spec. The client's ID is an HTTPS URL to its own description, which my server fetches. `client_id_metadata_document_supported: true` is in my metadata.
- **Dynamic Client Registration (DCR)**, deprecated but still allowed, as the fallback (`registration_endpoint`).

**What they actually used (checked in the live `oauthClient` table on 3 December 2026): both used CIMD.**

| Client | Client ID (a URL = CIMD) | Redirect URI | Registered by |
| --- | --- | --- | --- |
| Claude | `https://claude.ai/oauth/mcp-oauth-client-metadata` | `https://claude.ai/api/mcp/auth_callback` | `cimd` |
| ChatGPT | `https://chatgpt.com/oauth/client.json` | `https://chatgpt.com/connector_platform_oauth_redirect` | `cimd` |

Neither needed DCR. In Claude's "Add custom connector" dialog, the server was detected as supporting both "Sign in now" and "Use Claude's published identity (CIMD)", and I chose CIMD. DCR stays on only as the fallback for older clients.

**The CIMD fetch on Workers.** Fetching a URL that a client chose is a server-side request forgery (SSRF) risk. Better Auth's ready-made fetcher pins DNS and only runs on Node, so I wrote `src/cimd-fetch.ts`. It allows HTTPS only, refuses IP-literal and `localhost` / `.local` / internal hosts, refuses redirects, and limits the fetch to 5 seconds and 64 KB.

What's left is DNS rebinding (a public name that resolves to a private address). That's a small risk on Workers, because a Worker's outbound fetch can't reach a private network.

## Choices I made (and why)

| Choice | Why |
| --- | --- |
| `@better-auth/mcp` (`mcp()`), not `oauthProvider()` | It's the OAuth provider configured for MCP: it binds tokens to my `/mcp` resource and serves the protected resource metadata. Better Auth says never register both |
| D1 passed directly (`database: env.DB`) | Better Auth 1.7 has a built-in D1 dialect. The schema is generated from the same config by `npm run auth:schema` into `migrations/0001_better_auth.sql` (16 tables) and applied with `wrangler d1 migrations apply` |
| Only `authorization_code` + `refresh_token` grants | No `client_credentials`: every token belongs to a person, so the server always knows who is calling |
| **PBKDF2 (WebCrypto) for passwords** | Better Auth's default, scrypt in pure JavaScript, can use more CPU than the Workers Free plan allows per request (10 ms), which fails sign-up. PBKDF2 runs natively. I use 100,000 iterations, the Workers maximum; OWASP suggests 600,000, so this is a platform trade-off |
| Rate limits stored in D1, keyed on `cf-connecting-ip` | Every copy of the Worker shares them. Sign-in and sign-up are limited to 5 per minute per IP |
| Invites by link, no email | The `/company` page shows the link. It works only for the invited email address and expires in 48 hours |
| Consent page shows where you'll be sent back | Anyone can register a client named "Claude", but the redirect address can't be faked |
| Better Auth built **per request** | See "Problems I hit" |

## Problems I hit (and fixed)

1. **`ZodLazy is not a constructor` at startup.** Better Auth's OAuth provider loads a chunk with a dynamic `import()`, so esbuild wrapped Zod in a lazy initialiser. The MCP SDK then used Zod before that initialiser ran. Fix: `src/zod-first.ts` is imported first and touches Zod, so it initialises before the MCP SDK.
2. **500 on the second request (local dev).** Better Auth caches promises inside its instance, and Workers refuse to settle a promise in a different request from the one that created it (`handle_cross_request_promise_resolution`). The tests missed it, because they run in one Worker context. I found it by clicking through the pages in a browser. Fix: build the Better Auth instance per request; all its state is in D1 anyway.
3. **A new user had no active company.** Better Auth creates the session before my hook creates the personal company. Fix: a user with exactly one company never needs to choose.
4. **`npm install --legacy-peer-deps` dropped `vite`**, which vitest needs. Pinned `vite@8.4.0`, the same as step 03.

## Security review

| Area | Status |
| --- | --- |
| Token validation | Signature (in-process JWKS), issuer, audience = `/mcp`, expiry, `azp` required (so a browser-session JWT can't be used). The JWT plugin's `/token` endpoint is disabled. Tested: garbage token → 401, tampered company → 401 |
| Redirect URIs | Must be registered exactly; HTTPS only (loopback allowed for local dev); PKCE S256 required |
| Secrets | `BETTER_AUTH_SECRET` via `wrangler secret put`; `.dev.vars` is git-ignored; only `.dev.vars.example` is committed |
| CORS | Only the two `.well-known` documents allow any origin (without credentials). Pages and `/api/auth` stay same-origin |
| Pages | Strict Content-Security-Policy with a per-response nonce, `frame-ancestors 'none'` (no clickjacking), user data inserted with `textContent` only |
| Brute force | Sign-in/sign-up: 5 per minute per IP, shared across all Worker copies (D1) |
| **Known limits** | No email verification, so someone could sign up with another person's email address. Invites still need the secret link, which only the admin shares. Unauthenticated DCR lets anyone register a client, but a person still has to sign in and consent, and the consent page shows the real redirect host. Per-tool scopes and sealed confirmations come in step 16 |

## SSO and Enterprise-Managed Authorization (notes only)

I chose not to build SSO in this step, to keep time for steps 5–10.

- **SSO** (`@better-auth/sso`, OIDC or SAML): a company's staff sign in on my `/sign-in` page *with their company account* (Okta, Entra ID) instead of a password. It only changes **how the person proves who they are**. The connector's OAuth flow stays the same: my server still issues its own token, and my rules (company from the token, role from D1) still decide what they may do. The SSO provider would be linked to that company's organization, so new staff land in the right company.
- **Enterprise-Managed Authorization (EMA)** removes the consent click. The company's identity provider gives the AI app an **ID-JAG** (Identity Assertion JWT Authorization Grant) saying "this employee may use this server". My auth server would trade it for an ordinary access token (a JWT-bearer grant). To accept one I would need to:
  - verify it against the identity provider's published keys (JWKS);
  - check its `iss` is a trusted provider linked to a company, its `aud` is my auth server and it hasn't expired;
  - map its `sub` (and email, for existing accounts) to a user and a company in D1;
  - check that the user is still a member;
  - issue my own token with the same `org` claim.
- **Better Auth support:** Better Auth 1.7.29 has **no** built-in ID-JAG / JWT-bearer grant. There is an unofficial community plugin (`better-auth-id-jag`, version 0.9.0), but I wouldn't put a pre-1.0 third-party plugin into the sign-in path for this step. So EMA isn't built.

## How to run

```bash
cd step-04-auth
npm ci
cp .dev.vars.example .dev.vars          # then put a long random secret in it
npm run db:migrate:local                # create the auth tables in local D1
npm run dev                             # http://localhost:8787 (sign in at /sign-in)
npm test
npm run typecheck
```

To use your own Cloudflare account:

```bash
npx wrangler kv namespace create notes-step-04    # put the ID in wrangler.jsonc
npx wrangler d1 create auth-step-04               # put the ID in wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put BETTER_AUTH_SECRET
npm run deploy
```

Then set `BETTER_AUTH_URL` in `wrangler.jsonc` to your Worker's URL.

## Tests

`npm test`: **41 passed, 0 failed** (3 December 2026), in the Workers runtime with a real local D1. `npm run typecheck` passes.

- **Discovery (3):** 401 with the right `WWW-Authenticate`; protected resource metadata; authorization server metadata (CIMD + DCR, S256, no `client_credentials`).
- **Full sign-in (2):** sign-up creates a personal company with the user as admin; authorize → consent → token, and the JWT carries `aud`, `sub` and `org` and works on `/mcp`.
- **Tenant isolation and roles (11):**
  - User B (another company) can't list, read, attach or delete User A's note.
  - User C (a member of A's company) can't see A's notes either.
  - An admin sees only their own company's members; a member gets the 403-style error.
  - Someone in two companies is asked which one, and the token carries it.
  - An invite works only for the invited email.
  - Garbage and tampered tokens get 401.
  - A demoted admin loses the admin tool on the next call; a removed member gets 403 on the next request.
- **Security units (5):** PBKDF2 verify, salting and malformed hashes; the CIMD URL guard (IP literals, `localhost`, cloud metadata address, ports, credentials).
- **Carried forward (20):** all step 02–03 tests, now through the real OAuth flow.

## Client testing

On 3 December 2026 I tested the live server from claude.ai and ChatGPT with three accounts. Their email addresses are pixelated in the screenshots.

| Test user | Companies | Role |
| --- | --- | --- |
| **A**: Rida | Rida Naz's company | admin |
| **B**: Minahil | Minahil Naz's company (a different company) | admin |
| **C**: Hurriya | her own personal company **and** Rida Naz's company (joined through an invite link) | member of Rida's |

### Evidence (one screenshot per claim)

| File | What it proves |
| --- | --- |
| `claude.png` | **Claude as A**: after signing in through my OAuth flow, `create_note` saved "Price list for Karachi Foods" and `list_company_members` worked for an admin |
| `claude-2.png` | **The consent page** while connecting Claude: it names the app ("Allow Claude?"), the company the connection is for, and where I'll be sent back (`claude.ai`) |
| `claude-3.png` | **Claude as B: tenant isolation.** In the same chat where A had saved the note, the connector was reconnected as B. `list_notes` came back empty and `list_company_members` showed only B. Claude itself noticed that the server was answering for a different account |
| `chatgpt.png` | **ChatGPT as A (admin)**: `list_company_members` → Rida (admin) and Hurriya (member), after C accepted the invite |
| `chatgpt-2.png` | **ChatGPT as C (member): the role check.** `list_company_members` was refused: "role Member, not Admin" |
| `chatgpt-3.png` | **ChatGPT as C: notes are per user.** C is in A's company, yet sees 0 notes |
| `company.png` | **The invite flow**: C joined Rida's company as `member` from the invite link, and gets no "Invite a member" box (admins only) |

### Results

| # | Test | Expected | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 1 | Connect: discovery → sign-in → consent | sign-in page, then connected | ✅ (CIMD) | ✅ (CIMD) |
| 2 | Save a note as A | `create_note` | ✅ | — |
| 3 | A's note seen from the other app as A | same user, same notes | — | ✅ |
| 4 | Admin lists members | names and roles of own company only | ✅ (A) | ✅ (A) |
| 5 | Another company (B) | no notes, only own members | ✅ | — |
| 6 | Member (C) calls the admin tool | refused with the role | — | ✅ |
| 7 | Member of the same company (C) lists notes | empty: notes are per user | — | ✅ |
| 8 | C connects (two companies) | asked "Which company is this for?" | — | ✅ chose Rida Naz's company |

**Checked in the database (`oauthConsent`):** each connection is stored against the company chosen while connecting:
- Claude: Rida (Rida Naz's company), then Minahil (Minahil Naz's company);
- ChatGPT: Rida (Rida Naz's company), then Hurriya (**Rida Naz's company**, the one she picked on `/select-company`).

### What I learned

- **The company picker only appears when it matters.** When I reconnected Claude, the browser was still signed in as B, who has one company, so it went straight to consent. Only C, who belongs to two companies, was asked to choose. To switch users, sign out on `/company` first.
- **Both Claude and ChatGPT registered with CIMD** (a URL as the client ID), so DCR wasn't needed. Claude's connector dialog even detected it ("Use Claude's published identity: Detected").
- **The model notices when the server answers for someone else.** After the reconnect, Claude remembered A's note from earlier in the chat and said the empty list "doesn't match". The server rightly answered only for the person in the token, not for what the chat remembered.
- **ChatGPT turned the 403-style tool error into a clear explanation** ("Member access… ask a Stockroom company admin"). So an error message that says *why* and *what to do instead* pays off.

## Reflection

- **What I learned:** With Better Auth and CIMD I owned the whole OAuth flow (tokens, consent, the company picker, roles), which a hosted service like Clerk had always hidden from me.
- **What was hard and how I got past it:** A 500 error on every second request that the tests didn't catch. I found it by clicking through the pages myself, and fixed it by building Better Auth per request.
- **What I will learn next on my own:** Single sign-on with `@better-auth/sso` and Enterprise-Managed Authorization, which I decided not to build in this step.
