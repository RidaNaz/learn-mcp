/**
 * A local test host for the widgets (book: MCP Apps field guide F1, "Testing
 * a page"). Not part of the server, never deployed.
 *
 *   npm run build:widgets, then open dist/widgets/test-host.html
 *   (served over http, e.g. without `cf dev`: `python -m http.server -d dist/widgets`)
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
  { title: "get_stock_levels → stock table (sample, Show more calls the tool back)", widget: "stock-table", input: { limit: 3 }, result: result(S.stock, "Stock levels") },
  { title: "list_low_stock → reorder form (sample)", widget: "reorder-form", input: {}, result: result(S.reorder, "Low stock") },
  { title: "get_purchase_order → order card (sample, the button submits)", widget: "purchase-order-card", input: { ref: "PO-00042" }, result: result(S.order, "PO-00042") },
  { title: "get_inventory_overview → KPI cards (sample)", widget: "kpi-cards", input: {}, result: result(S.kpis, "Inventory overview") },
];

/** Sample answers for the tools a widget calls back (the sample answers below). */
function answer(name: string, _args: Json) {
  if (name === "get_stock_levels") return result(S.stockMore, "More stock");
  if (name === "create_purchase_order") return result(S.order, "Draft created");
  if (name === "submit_purchase_order") return result(S.orderSubmitted, "Submitted");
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
