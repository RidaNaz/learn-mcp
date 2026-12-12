Live MCP URL: https://learn-mcp-step-20.ridanaaz.workers.dev/mcp

# Step 20 notes: Billing and distribution

## Tests and client check

- All tests passed: 34 test files, 560 tests passed, none skipped (full run on 2026-12-12).
- Claude and ChatGPT both connected to Step 20.
- For the limit screenshots only, the Free plan allowance was set to 3 requests and then restored to 500. `claude-limit.png` and `chatgpt-limit.png` show the server refusing the next call with "Monthly usage limit reached." Hurriya's company was used in Claude and Minahil's in ChatGPT, so one company's usage did not count against the other.
- The Worker runs in Singapore (`aws:ap-southeast-1`), next to the auth database. Claude's token request comes from Virginia and was cancelled at 10 seconds when the Worker ran there.

## Reflection

What I learned: I learned how plans, usage limits, and Stripe test-mode billing work together in an MCP app, and how to connect the server in Claude and ChatGPT.
What was hard and how I got past it: Getting the billing setup and client connections working took troubleshooting. I checked each part and retried the connection until both clients connected successfully.
What I will learn next on my own: I will learn how to prepare an MCP app for a public directory, including its privacy, support, and reviewer requirements.
