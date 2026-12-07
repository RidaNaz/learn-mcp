/**
 * The MCP Apps widgets as ui:// resources (step 9), with the standard
 * @modelcontextprotocol/ext-apps server helpers only.
 *
 * A tool shows a widget by naming its resource in `_meta.ui.resourceUri`
 * (widgetMeta below). The host reads that resource (resources/read), renders
 * it in a sandboxed iframe and passes it the tool's input and result. A host
 * without MCP Apps ignores `_meta.ui` and the model reads the tool's text, so
 * every widget tool still answers in words (book lesson 20.9).
 *
 * The pages are the same for every company and user: no data is baked into
 * them. The data arrives only in the tool result, from the caller's own
 * company, and the widget's own calls go back through the host with the
 * user's token, so the server checks the company on each of them too.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, RESOURCE_URI_META_KEY, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { WIDGET_CSS, WIDGET_SCRIPT } from "../dist/widget-bundle";
import { WIDGETS, widgetPage, type WidgetName } from "./widget-page";

export { WIDGETS, type WidgetName };

/**
 * The `_meta` a tool needs to show a widget. `ui.resourceUri` is the current
 * key; the flat "ui/resourceUri" is the older spelling of the same standard
 * key, which the ext-apps helper also sets, for hosts that still read it.
 */
export function widgetMeta(name: WidgetName) {
  return { ui: { resourceUri: WIDGETS[name].uri }, [RESOURCE_URI_META_KEY]: WIDGETS[name].uri };
}

/** What the iframe may reach: nothing outside the page (no external scripts, images or fetches). */
const UI_META = { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } };

export function registerWidgets(server: McpServer): void {
  for (const name of Object.keys(WIDGETS) as WidgetName[]) {
    const { title, uri } = WIDGETS[name];
    registerAppResource(
      server,
      name,
      uri,
      { title, description: `The ${title.toLowerCase()} widget (an MCP Apps page).`, _meta: UI_META },
      async () => ({
        contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: widgetPage(name, WIDGET_SCRIPT, WIDGET_CSS), _meta: UI_META }],
      }),
    );
  }
}
