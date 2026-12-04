/**
 * A local test host for the widgets (book: MCP Apps field guide F1, "Testing
 * a page"). Not part of the server, never deployed.
 *
 *   npm run build:widgets, then open dist/widgets/test-host.html
 *   (served over http, e.g. `npx wrangler dev`-free: `python -m http.server -d dist/widgets`)
 *
 * It does what Claude or ChatGPT does, with the standard AppBridge from
 * @modelcontextprotocol/ext-apps: loads each ui:// page into a sandboxed
 * iframe, sends it a sample tool input and result, answers its
 * callServerTool requests with sample data, and can switch light and dark.
 * Every message the widget sends to the "host" is written to the log.
 */
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import * as S from "./samples.ts";

declare global {
  interface Window {
    WIDGET_PAGES: Record<string, string>;
  }
}

type Json = Record<string, unknown>;
const result = (data: unknown, text: string) => ({ content: [{ type: "text" as const, text }], structuredContent: data as Json });
const failure = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

/** The cases to show: which page, which tool input and which result. */
const CASES: Array<{ title: string; widget: string; input: Json; result: ReturnType<typeof result> | ReturnType<typeof failure> }> = [
  { title: "list_orders → orders table (click a row; Show more)", widget: "orders-table", input: { limit: 3 }, result: result(S.ordersPage1, "3 of 5 orders") },
  { title: "get_sales_summary (month) → chart", widget: "sales-chart", input: { group_by: "month" }, result: result(S.salesByMonth, "Sales by month") },
  { title: "get_sales_summary (product) → chart", widget: "sales-chart", input: { group_by: "product" }, result: result(S.salesByProduct, "Sales by product") },
  { title: "open_order_form → form (Record order; 'City Mart' is refused)", widget: "order-form", input: {}, result: result(S.orderForm, "The order form is open") },
  { title: "list_orders error → error state", widget: "orders-table", input: { cursor: "bad" }, result: failure("That cursor isn't valid here.") },
];

/** Sample answers for the tools a widget calls back, like our server would give. */
function answer(name: string, args: Json) {
  if (name === "list_orders") return result(S.ordersPage2, "2 more orders");
  if (name === "get_order") return args.order_ref === "SO-1219" ? result(S.orderDetail, "Order SO-1219") : failure(`No order ${String(args.order_ref)} in your company.`);
  if (name === "create_order") {
    if (args.customer === "City Mart") return failure("City Mart is on credit hold (sample error from the test host).");
    const items = args.items as Array<{ product: string; quantity: number }>;
    const price = new Map(S.orderForm.products.map((p) => [p.name, p.list_price]));
    const lines = items.map((it, i) => ({ line_no: i + 1, product: it.product, quantity: it.quantity, unit_price: price.get(it.product)!, line_total: price.get(it.product)! * it.quantity }));
    return result({ order_ref: "SO-1220", ordered_at: "2026-12-04", customer: args.customer, email: "x@example.test", city: "Lahore", lines, total: lines.reduce((s, l) => s + l.line_total, 0) }, "Saved.");
  }
  return failure(`Unknown tool ${name}`);
}

const log = document.getElementById("log")!;
const write = (line: string) => (log.textContent = `${new Date().toLocaleTimeString()}  ${line}\n${log.textContent}`);
let theme: "light" | "dark" = "light";
const bridges: AppBridge[] = [];

for (const c of CASES) {
  const box = document.createElement("section");
  box.innerHTML = `<h2></h2>`;
  box.querySelector("h2")!.textContent = c.title;
  const frame = document.createElement("iframe");
  // Like the real hosts: scripts may run, but the page is its own origin.
  frame.sandbox.add("allow-scripts", "allow-forms");
  frame.srcdoc = window.WIDGET_PAGES[c.widget]!;
  box.append(frame);
  document.getElementById("cases")!.append(box);

  const bridge = new AppBridge(null, { name: "Stockroom test host", version: "1.0.0" }, { serverTools: {}, updateModelContext: { text: {} } } as never);
  bridge.setHostContext({ theme, displayMode: "inline" });
  bridge.oncalltool = async (params) => {
    write(`${c.widget} → callServerTool ${params.name} ${JSON.stringify(params.arguments)}`);
    await new Promise((r) => setTimeout(r, 400)); // a little network delay
    return answer(params.name, (params.arguments ?? {}) as Json);
  };
  bridge.onupdatemodelcontext = async (params) => (write(`${c.widget} → updateModelContext ${JSON.stringify(params.content)}`), {});
  bridge.onmessage = async (params) => (write(`${c.widget} → sendMessage ${JSON.stringify(params.content)}`), {});
  bridge.addEventListener("sizechange", ({ height }) => height && (frame.style.height = `${height}px`));
  bridge.oninitialized = async () => {
    write(`${c.widget}: connected`);
    await bridge.sendToolInput({ arguments: c.input });
    await bridge.sendToolResult(c.result);
  };
  frame.addEventListener("load", () => bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!)), { once: true });
  bridges.push(bridge);
}

document.getElementById("theme")!.addEventListener("click", () => {
  theme = theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  for (const b of bridges) void b.sendHostContextChange({ theme });
  write(`theme → ${theme}`);
});
