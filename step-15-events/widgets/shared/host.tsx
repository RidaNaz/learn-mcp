/**
 * The one way every widget talks to its host, with the standard MCP Apps
 * APIs only (@modelcontextprotocol/ext-apps): nothing Claude-only or
 * ChatGPT-only (no window.openai), so the same widget runs in both.
 *
 *   host → widget: the tool's input (ontoolinput) and result (ontoolresult),
 *                  theme and style variables (useHostStyles);
 *   widget → host: callServerTool (a tool on OUR server, through the host,
 *                  with the user's own sign-in, so the server checks the
 *                  company again), updateModelContext.
 */
import { createRoot } from "react-dom/client";
import { useState, type ReactNode } from "react";
import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";

export type ToolResult = Awaited<ReturnType<App["callServerTool"]>>;

/** The text parts of a tool result: what the model reads, and our error messages. */
export function textOf(result: ToolResult): string {
  return (result.content ?? [])
    .flatMap((c) => (c.type === "text" ? [c.text] : []))
    .join("\n");
}

/**
 * Calls a tool on our server from inside the widget. A tool error (isError)
 * comes back as `error`, with the server's own recoverable message.
 */
export async function callTool<T>(app: App, name: string, args: Record<string, unknown>): Promise<{ data: T | null; error: string | null }> {
  try {
    const result = await app.callServerTool({ name, arguments: args });
    if (result.isError) return { data: null, error: textOf(result) || "The tool returned an error." };
    return { data: (result.structuredContent as T | undefined) ?? null, error: null };
  } catch (e) {
    return { data: null, error: e instanceof Error ? e.message : "The app couldn't reach the server." };
  }
}

export interface WidgetState<T> {
  app: App | null;
  /** The tool's structured result, once it arrives (null before, or on an error). */
  data: T | null;
  /** The arguments the model called the tool with, e.g. list_orders' filters. */
  input: Record<string, unknown>;
  /** The tool's error message, if it returned one. */
  error: string | null;
  waiting: boolean;
}

export function useWidget<T>(name: string): WidgetState<T> {
  const [result, setResult] = useState<ToolResult | null>(null);
  const [input, setInput] = useState<Record<string, unknown>>({});
  const [cancelled, setCancelled] = useState(false);
  const { app, error: connectError } = useApp({
    appInfo: { name, version: "15.0.0" },
    capabilities: {},
    // Handlers are set BEFORE connecting, so the first result isn't missed.
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput(params.arguments ?? {});
      created.ontoolresult = (params) => setResult(params);
      created.ontoolcancelled = () => setCancelled(true);
    },
  });
  // The host's theme (light/dark) and colour and font variables.
  useHostStyles(app, app?.getHostContext());

  if (connectError) return { app, data: null, input, error: `Couldn't connect to the chat app: ${connectError.message}`, waiting: false };
  if (cancelled) return { app, data: null, input, error: "The tool call was cancelled.", waiting: false };
  if (!result) return { app, data: null, input, error: null, waiting: true };
  if (result.isError) return { app, data: null, input, error: textOf(result) || "The tool returned an error.", waiting: false };
  return { app, data: (result.structuredContent as T | undefined) ?? null, input, error: null, waiting: false };
}

/** Loading and error states every widget shows the same way. */
export function Frame({ title, state, children }: { title: string; state: Pick<WidgetState<unknown>, "error" | "waiting">; children?: ReactNode }) {
  return (
    <main className="card" aria-busy={state.waiting}>
      <h1>{title}</h1>
      {state.waiting ? <p className="muted">Loading…</p> : null}
      {state.error ? (
        <p className="error" role="alert">
          {state.error}
        </p>
      ) : null}
      {!state.waiting && !state.error ? children : null}
    </main>
  );
}

/** Mounts a widget into the page's #root. */
export function mount(node: ReactNode): void {
  createRoot(document.getElementById("root")!).render(node);
}
