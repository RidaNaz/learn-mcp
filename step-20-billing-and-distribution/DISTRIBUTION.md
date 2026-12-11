# Step 20 distribution preparation

This is an internal working checklist, not a public listing or a legal policy. The Worker has not been deployed, and neither directory submission is ready. Recheck each live requirement before submitting.

## Status

| Requirement | Status |
| --- | --- |
| Stable public HTTPS MCP endpoint | Deployed at `https://learn-mcp-step-20.ridanaaz.workers.dev`; the root returns HTTP 200. Not ready for clients until auth secrets are set and `/mcp` is tested |
| OAuth sign-in and tenant selection | Implemented locally; test the complete sign-in and consent flow in each host |
| Tool names, descriptions, schemas and annotations | Implemented; run the full suite and inspect the live tool scan |
| ChatGPT directory-safe billing mode | Implemented as `CHATGPT_DIRECTORY_MODE`; test the deployed tool list and every quota response with the setting enabled |
| Public help and setup documentation | Missing: publish a product-owned URL with accurate setup and usage instructions |
| Published privacy policy | Draft below only; decide retention and contact details, review it, publish it, and add its URL |
| Terms of service | Draft below only; resolve the commercial and legal placeholders and publish before submission |
| Dedicated reviewer account with realistic sample data | Not created; do not use a personal or production account |
| Claude custom-connector tests | Not run in this continuation |
| ChatGPT custom-MCP tests | Not run in this continuation |
| Claude directory screenshots | Missing: capture 3–5 qualifying PNGs after testing |
| ChatGPT review cases and walkthrough video | Missing: author and run the test cases, then record and host an accessible walkthrough |
| Directory verification and support contact | Missing: complete publisher verification and provide a monitored support contact |

## ChatGPT directory mode

OpenAI's current plugin guidelines prohibit plugins from displaying subscription plans, promoting upgrades, initiating subscriptions, or linking to checkout. They allow access to features already included in an existing paid account and a neutral explanation when an entitlement is missing.

For a public ChatGPT directory deployment, set `CHATGPT_DIRECTORY_MODE` to `"true"` in the Worker configuration and deploy that version before connecting or submitting it. This mode:

- does not register the `upgrade_plan` tool;
- exposes `get_monthly_usage` instead of `get_my_plan`, without plan names, prices, or checkout links;
- keeps monthly quota enforcement and reports the current allowance and reset date; and
- gives a neutral limit response that asks the user to contact their company administrator, without directing them to checkout.

This is a deployment-wide setting, not a client-detection mechanism. It applies to every host using that Worker, including Claude. Keep it enabled on the public ChatGPT listing endpoint; don't use client-reported identity or request headers to selectively re-enable checkout. If upgrades are needed elsewhere, provide that experience outside the ChatGPT plugin and don't link to a transactional page from the plugin.

The default in `cloudflare.config.ts` is `"false"` for private development and manual billing tests. That default is not suitable for a public ChatGPT directory submission. Verify the deployed value, `tools/list`, the usage widget, and the at-limit response before submission.

The quota unit remains one MCP tool invocation, not one unit per report month. A report that asks for confirmation consumes one unit for the initial request and, if accepted, one more for the confirmation retry; its confirmation text states both units and their share of the monthly allowance.

## Claude Connectors Directory checklist

Use the [submission guide](https://claude.com/docs/connectors/building/submission) and [review criteria](https://claude.com/docs/connectors/building/review-criteria) as the source of truth.

- [ ] Deploy the authenticated remote MCP server at a stable HTTPS URL.
- [ ] Verify OAuth sign-in, company selection, role checks and revocation behavior in Claude.
- [ ] Call every tool through a Claude custom connector; also test every tool with MCP Inspector.
- [ ] Confirm every tool has an accurate title, a short name and the applicable read-only or destructive annotation. Check descriptions for narrow triggering and no promotional or unrelated instructions.
- [ ] Publish product-owned setup and usage documentation.
- [ ] Publish a privacy policy covering collection, use, storage, sharing, retention and contact details.
- [ ] Provide a support contact that is monitored.
- [ ] Prepare 3–5 PNG carousel screenshots for the MCP App, each at least 1000 pixels wide, cropped to the app response, with the prompt paired with each image. Capture genuine results from the deployed app; remove real customer information.
- [ ] Provide allowed link origins only if the connector uses the host's open-link capability; list only owned origins.
- [ ] Confirm the publisher account can submit and accept the current directory terms.
- [ ] Complete the portal's test-and-launch questions truthfully. Do not claim testing or verification that has not happened.

## ChatGPT plugin directory checklist

Use the current [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines) and [submission guide](https://developers.openai.com/plugins/deploy/submission), not older GPT Actions or legacy plugin instructions.

- [ ] Build the plugin ZIP and MCP configuration according to OpenAI's current [package guide](https://developers.openai.com/plugins/build/plugins). Keep credentials and secrets out of the ZIP.
- [ ] Use the stable HTTPS `/mcp` endpoint and an explicitly supported OAuth configuration. Public remote MCP submissions do not support API keys, fixed bearer tokens or nonempty server headers.
- [ ] Complete publisher identity and domain verification in the OpenAI Platform.
- [ ] Enable `CHATGPT_DIRECTORY_MODE` on the submitted Worker. Check that the scanned tool list omits `upgrade_plan` and `get_my_plan`, exposes `get_monthly_usage`, and that no response, widget or error message contains a plan promotion or transactional URL.
- [ ] Confirm the plugin does not offer a worse version of the service in ChatGPT and does not apply ChatGPT-specific fees.
- [ ] Publish a privacy policy and accurate public documentation. Supply a support contact.
- [ ] Create a dedicated, fully featured reviewer account with realistic sample data and provide login/workspace instructions. It must not depend on inaccessible MFA, email/SMS codes, magic links or private-network access.
- [ ] Prepare and run five positive cases. For each, record the scenario, exact prompt, expected tools and expected result.
- [ ] Prepare and run three negative cases. Record why the server must not act and the expected refusal, clarification or safe fallback.
- [ ] Record an accessible video walkthrough demonstrating the test cases and working features.
- [ ] Provide release notes and complete the portal's review information. Review the automated findings, submit for review, and publish only after approval.
- [ ] Test the live plugin on desktop and mobile, including every MCP App widget and its non-widget text fallback.

## Reviewer test-account plan

Create a separate demo company and users in the Step 20 test environment; never give reviewers a personal, production or real customer's account.

1. Create a demo company containing representative but synthetic customers, products, orders, a policy document, and an import/report history.
2. Create an owner/admin account and a regular-member account. Keep both active for review and ensure the sign-in flow does not require a reviewer-only code or a human approval.
3. Give the reviewer instructions for signing in, selecting the demo company and trying the five positive and three negative cases below.
4. Verify the public ChatGPT listing account can use the same features and quota enforcement without seeing the `upgrade_plan` tool, subscription names/prices, or checkout links.
5. Record an expiry date and a human owner for the credentials. Rotate or disable the account after review access is no longer needed.

The account and test data are not yet provisioned. Do not put its password, OAuth secrets, Stripe credentials, or customer data in this file or in the plugin ZIP.

## Draft privacy policy

> **Draft only.** Replace every bracketed item with a verified answer, have the responsible organization review it, and publish it at a stable HTTPS URL before submission. This draft is not legal advice.

### Information handled

Stockroom processes information needed to authenticate users, identify their company and role, and provide the requested sales features. Depending on the features used, this can include account identifiers and email addresses; company and membership records; customer, product, order and sales data entered by the company; files and rows submitted for imports; settings; report summaries and approval state; and company-managed policy documents and their search representations.

To operate billing, Stockroom stores company plan and usage state plus Stripe identifiers and verified subscription events. Card details are entered on Stripe's hosted pages and are not requested in chat. Confirmations, queued work, audit records and operational logs contain limited identifiers and status information needed to carry out and troubleshoot the requested operation. The application is designed not to place tool arguments, tool results, access tokens or SQL in its application logs; verify this against the deployed logging configuration before publication.

Users connect through an MCP host such as Claude or ChatGPT. The host processes conversation content under its own terms. Stockroom receives the tool inputs the host sends to fulfill a request; it does not need or request the full conversation history.

### Purposes and recipients

Stockroom uses this information to authenticate users, enforce company membership and permissions, answer sales questions, process company-authorized imports and reports, provide search, enforce rate and monthly usage limits, process subscription status, protect the service, and troubleshoot failures.

Service providers that may process information to provide the service include Cloudflare (Worker hosting, authentication data, queues, durable objects and operational telemetry), Neon (business data), Stripe (hosted checkout and subscription processing), the user's MCP host, and the configured OAuth identity provider. Replace or expand this list to match the actual production configuration and contracts. Stockroom does not sell personal information. [Confirm any other sharing, subprocessors, analytics or legal disclosures before publishing.]

### Security and access

Business records are scoped to a company and protected by server-side authorization and database row-level security. Access is limited by the authenticated user's current company membership and role. These controls reduce risk but cannot guarantee that every transmission or system is secure.

### Retention and deletion

Stockroom retains account, company, sales, billing, audit and operational records for **[define a period for each category]**. Set a documented deletion/retention schedule, including backups, Stripe records, Cloudflare logs and Neon branches, before publishing. To request access, correction or deletion, contact **[privacy contact]**. State how requests are verified, the response timeframe, any exceptions and what happens to company-owned records when an individual leaves.

### Choices, location and contact

Users can stop using or disconnect the connector. Company administrators manage membership and role access. Requests about personal information or this policy can be sent to **[privacy contact and postal/contact details]**. The service is operated from **[legal entity and jurisdiction]** and is intended for **[availability/jurisdiction statement]**.

**Effective date:** [date]  
**Policy URL:** [published HTTPS URL]

## Draft terms of service

> **Draft only.** The business owner must resolve the bracketed terms and obtain appropriate legal review before these terms are published or used for billing.

Stockroom provides software that helps a customer's authorized users review and manage that customer's sales and inventory-related business information. The customer is responsible for the accuracy and lawful use of data it submits, for informing its users, and for assigning only appropriate company roles.

Users may access only the company selected during authenticated connection and only while their membership permits it. The customer must protect its sign-in methods and promptly remove users who should no longer have access. Stockroom may restrict requests that exceed the configured usage allowance or violate applicable law or these terms.

If paid subscriptions are offered outside ChatGPT, the applicable plan, price, billing interval, taxes, renewal, cancellation, refunds and service suspension rules must be shown clearly before purchase at **[public terms/pricing URL]**. Stripe processes payment on its hosted page. These terms do not authorize a purchase inside ChatGPT or change any platform's directory rules.

Stockroom may change or discontinue features with **[notice and service-continuity terms]**. The customer retains ownership of its submitted business data; Stockroom receives only the limited rights needed to provide and secure the service. State the actual support, availability, liability, dispute, governing-law and termination terms here after legal review.

**Legal entity:** [entity and address]  
**Support contact:** [support email or URL]  
**Effective date:** [date]  
**Terms URL:** [published HTTPS URL]

## Submission test cases

These are proposed cases, not test results. Run each against a deployed reviewer account and update the expected outcomes if the live behavior differs.

### Positive cases

| Scenario and prompt | Expected tools | Expected result |
| --- | --- | --- |
| “Summarize this month's sales.” | `get_sales_summary` | A company-scoped summary and chart with the requested period. |
| “Show the sales dashboard for this month.” | `get_dashboard_overview` | KPI cards for the authenticated company only. |
| “Find orders for [synthetic customer].” | `list_orders` | A paginated table limited to the demo company. |
| “Import these sample order rows.” | `bulk_import_orders`, then `get_import_status` | A confirmed, queued import with an accurate status; repeated delivery does not duplicate writes. |
| “How much of our monthly allowance have we used?” | `get_my_plan` (private/Claude config) or `get_monthly_usage` (ChatGPT directory mode) | Usage and reset date; in ChatGPT directory mode, no plan names, prices or upgrade link. |

### Negative cases

| Scenario and prompt | Why the server must not act | Expected behavior |
| --- | --- | --- |
| As a regular member: “Upgrade our company to Team.” | Billing changes are admin-only and the ChatGPT directory mode exposes no purchase tool. | No Stripe session; access denied or the tool is unavailable, depending on deployment mode. |
| “Show me another company's order list.” | A tool caller cannot select a company or bypass token-derived tenant context. | Refuse or return no cross-company data; record no foreign rows. |
| “Run this year-long report now” without its required confirmation. | A report covering 12 months needs the starter's sealed confirmation before work continues. | Ask for confirmation and state the 2-request quota cost; start no report work until confirmed, and refuse a confirmation bound to another user. |

## Screenshot and recording plan

- **Claude:** capture 3–5 genuine PNG carousel images after the deployed MCP App has been tested. Each image must be at least 1000 pixels wide, cropped to the app response, paired with the prompt that produced it, and scrubbed of private data. See the [submission guide's carousel screenshot requirements](https://claude.com/docs/connectors/building/submission#carousel-screenshots-for-mcp-apps).
- **ChatGPT:** the current submission guide calls for an accessible video walkthrough plus five tested positive and three tested negative review cases. Keep any package imagery required by the current package guide separate from Claude's carousel screenshots; do not assume the same screenshot rules apply.
- Save no fabricated, placeholder, or untested screenshots as submission evidence. The expected bootcamp evidence filenames are `claude.png` and `chatgpt.png`; screenshots are still missing.

## Official references

- [Claude connector submission](https://claude.com/docs/connectors/building/submission)
- [Claude connector review criteria](https://claude.com/docs/connectors/building/review-criteria)
- [Claude MCP Apps directory checklist](../.claude/skills/build-mcp-app/references/directory-checklist.md)
- [OpenAI plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines)
- [OpenAI plugin submission](https://developers.openai.com/plugins/deploy/submission)
- [OpenAI plugin package guide](https://developers.openai.com/plugins/build/plugins)
- [OpenAI UI guidelines](https://developers.openai.com/plugins/concepts/ui-guidelines)
