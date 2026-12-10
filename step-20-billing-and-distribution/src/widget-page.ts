/**
 * Builds one widget's HTML page (step 9): the shared CSS and script inline,
 * and the name of the widget to mount. Kept apart from src/widgets.ts so the
 * build script can use it too, for the preview pages in dist/widgets/.
 */
/**
 * The widget library (step 20). `use` says what each screen is for, in words
 * the model reads next to the tool descriptions, so it can pick between them:
 * KPI cards for headline numbers, a chart for a trend or ranking, a data table
 * for a list, the orders table for orders, a form to enter one, and the report
 * status for a long report.
 */
export const WIDGETS = {
  "orders-table": { title: "Orders table", uri: "ui://stockroom/orders-table.html", use: "Orders, newest first, with paging and each order's lines. For questions about individual orders." },
  "sales-chart": { title: "Sales chart", uri: "ui://stockroom/sales-chart.html", use: "Bars of revenue by month, product or customer, with dashed projected months for a forecast. For trends and comparisons." },
  "order-form": { title: "New order form", uri: "ui://stockroom/order-form.html", use: "A form to enter one new order. For taking an order, not for reading data." },
  "task-status": { title: "Report status", uri: "ui://stockroom/task-status.html", use: "A long sales report's progress, then the finished report. For reports that take time." },
  "kpi-cards": { title: "Key figures", uri: "ui://stockroom/kpi-cards.html", use: "A few headline numbers, each with its change against the period before. For 'how did we do?' questions and status at a glance." },
  "data-table": { title: "Data table", uri: "ui://stockroom/data-table.html", use: "A short ranked or filtered list with named columns, such as top products or customers who went quiet. For list questions that are not orders." },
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
