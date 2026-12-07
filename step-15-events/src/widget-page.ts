/**
 * Builds one widget's HTML page (step 9): the shared CSS and script inline,
 * and the name of the widget to mount. Kept apart from src/widgets.ts so the
 * build script can use it too, for the preview pages in dist/widgets/.
 */
export const WIDGETS = {
  "orders-table": { title: "Orders table", uri: "ui://stockroom/orders-table.html" },
  "sales-chart": { title: "Sales chart", uri: "ui://stockroom/sales-chart.html" },
  "order-form": { title: "New order form", uri: "ui://stockroom/order-form.html" },
  "task-status": { title: "Report status", uri: "ui://stockroom/task-status.html" },
} as const;

export type WidgetName = keyof typeof WIDGETS;

export function widgetPage(name: WidgetName, script: string, css: string): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">` +
    `<title>${WIDGETS[name].title}</title><style>${css}</style></head>` +
    `<body><div id="root" data-widget="${name}"></div>` +
    // "</script" inside the code would end the inline <script> early.
    `<script>${script.replaceAll("</script", "<\\/script")}</script></body></html>`
  );
}
