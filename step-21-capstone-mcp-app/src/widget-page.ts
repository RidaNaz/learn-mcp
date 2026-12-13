/**
 * Builds one widget's HTML page (step 9): the shared CSS and script inline,
 * and the name of the widget to mount. Kept apart from src/widgets.ts so the
 * build script can use it too, for the preview pages in dist/widgets/.
 */
/**
 * The widget library (step 21: the four inventory screens). `use` is the
 * sentence the model reads next to the tool descriptions, so it picks one
 * screen from the user's intent: the table to see stock, the form to decide
 * a reorder, the card for one purchase order, the KPI cards for the headlines.
 */
export const WIDGETS = {
  "stock-table": { title: "Stock levels", uri: "ui://stockroom/stock-table.html", use: "Use when the user wants to SEE stock or find a product: a table of products with on-hand, on-order, reorder point and status (ok, low or out). For 'show me the stock', 'do we have rice?' and a supplier or status filter. It can load more rows. Not for deciding an order (the reorder form) or for headline numbers (the KPI cards)." },
  "reorder-form": { title: "Reorder", uri: "ui://stockroom/reorder-form.html", use: "Use when the user wants to DECIDE what to reorder: products at or below their reorder point, grouped by supplier, with a quantity to edit and a button that creates a DRAFT purchase order (nothing is ordered until it is submitted and approved). For 'what should we reorder?' and 'raise a draft for the low items'. It can load more products. Not for browsing healthy stock (the stock table) or for one existing order (the purchase-order card)." },
  "purchase-order-card": { title: "Purchase order", uri: "ui://stockroom/purchase-order-card.html", use: "Use when the user is looking at ONE purchase order, or has just created, submitted, approved or received one: its lines, total and status, and the next step as a button (submit, approve or receive everything outstanding). For 'show me PO-00042' and after creating a draft. Cancelling stays in the chat, because it needs a typed confirmation. Not for a list of orders (answer that in text) or for stock levels." },
  "kpi-cards": { title: "Key figures", uri: "ui://stockroom/kpi-cards.html", use: "Use when the user wants the HEADLINES rather than a list: how many products, how many are low or out, the value of stock on hand, and purchase orders waiting for approval or delivery. For 'how are we doing on stock?' and the start of a review. For the rows behind a number, use the stock table, the reorder form or a purchase order. Not a sales trend and not a comparison with last period." },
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
