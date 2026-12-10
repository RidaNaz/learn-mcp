# Step 19 dashboard manual pass

Run each prompt from `dashboard-prompts.json` in a fresh conversation as the
listed role. Repeat the full set in claude.ai and ChatGPT.
Check both the first tool called and the rendered widget. A tool call with no
widget, the wrong widget, or a result from another tool is a miss. These
prompts are read-only; do not add a write prompt to this pass.

Each prompt was run in its own fresh conversation in both clients. A passing
result means the expected tool was called and its expected widget rendered.

| # | Role | Expected tool | Expected widget | claude.ai | ChatGPT | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | manager | `get_dashboard_overview` | `kpi-cards` | ✅ | ✅ |  |
| 2 | manager | `get_dashboard_overview` | `kpi-cards` | ✅ | ✅ |  |
| 3 | manager | `get_dashboard_overview` | `kpi-cards` | ✅ | ✅ | Revised wording selected KPI cards in ChatGPT. |
| 4 | manager | `get_dashboard_overview` | `kpi-cards` | ✅ | ✅ |  |
| 5 | manager | `get_sales_forecast` | `sales-chart` | ✅ | ✅ | The original 2025 period lacked history; Jan–Oct 2026 rendered the expected chart. |
| 6 | manager | `get_sales_forecast` | `sales-chart` | ✅ | ✅ | The original 2025 period lacked history; Jan–Oct 2026 rendered the expected chart. |
| 7 | manager | `get_sales_forecast` | `sales-chart` | ✅ | ✅ |  |
| 8 | manager | `get_sales_summary` | `sales-chart` | ✅ | ✅ |  |
| 9 | manager | `get_sales_summary` | `sales-chart` | ✅ | ✅ |  |
| 10 | manager | `get_sales_summary` | `sales-chart` | ✅ | ✅ |  |
| 11 | manager | `get_sales_summary` | `sales-chart` | ✅ | ✅ |  |
| 12 | manager | `answer_business_question` | `data-table` | ✅ | ✅ |  |
| 13 | manager | `answer_business_question` | `data-table` | ✅ | ✅ |  |
| 14 | manager | `answer_business_question` | `data-table` | ✅ | ✅ |  |
| 15 | manager | `answer_business_question` | `data-table` | ✅ | ✅ | Returned an empty result: no customers lacked a 2026 purchase. |
| 16 | manager | `answer_business_question` | `data-table` | ✅ | ✅ |  |
| 17 | manager | `answer_business_question` | `data-table` | ✅ | ✅ | Last 12 complete months shown as Dec 1, 2025–Nov 30, 2026. |
| 18 | staff | `list_orders` | `orders-table` | ✅ | ✅ | Tested as Hurriya. |
| 19 | staff | `list_orders` | `orders-table` | ✅ | ✅ | Tested as Hurriya. |
| 20 | staff | `get_my_workspace_status` | `kpi-cards` | ✅ | ✅ | Tested as Hurriya; no draft order or import existed. |

## Results

- claude.ai: 20/20 expected tools and widgets observed in fresh conversations
- ChatGPT: 20/20 expected tools and widgets observed in fresh conversations

For each miss, record the prompt, selected tool, whether a widget appeared,
and the description or prompt change made. Rerun any failed prompt in a new
conversation after a change before counting it as a pass.
