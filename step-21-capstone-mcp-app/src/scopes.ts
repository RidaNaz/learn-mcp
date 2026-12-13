/**
 * OAuth scopes per tool (least privilege for the TOKEN).
 *
 * Two independent checks decide whether a call may run (book lesson 18.4):
 *  - the SCOPE: what this person allowed this app (Claude, ChatGPT…) to do
 *    when they consented. It's in the signed token, and MCP SDK v2's
 *    `requireScopes` checks it before the tool runs. A missing scope gets an
 *    HTTP 403 `insufficient_scope` challenge naming the scope, so the client
 *    can ask the user for more (step-up).
 *  - the ROLE: what this person may do in this company. Better Auth's "member"
 *    is Stockroom's staff and its "admin" is a manager. `requireScopes` knows
 *    nothing about roles, so the tools still check `tenant.role`, read from D1
 *    on every request.
 *
 * A staff token can carry company:admin and still be refused (role). A
 * manager's token without company:admin is refused too (scope).
 */
export const SCOPES = {
  /** Read the company's stock, suppliers, purchase orders and settings. */
  read: "stock:read",
  /** Record stock movements and draft or submit purchase orders. */
  write: "stock:write",
  /** Manager-only work: members, settings, approvals and cancellations. */
  admin: "company:admin",
} as const;

export type Scope = (typeof SCOPES)[keyof typeof SCOPES];
export const MCP_SCOPES: Scope[] = [SCOPES.read, SCOPES.write, SCOPES.admin];

/** Plain-language lines for the consent page. */
export const SCOPE_DESCRIPTIONS: Record<Scope, string> = {
  "stock:read": "Read your company's stock levels, suppliers, purchase orders and settings",
  "stock:write": "Record stock movements and draft or submit purchase orders",
  "company:admin": "Manager tasks (only if you are a manager): members, settings, approvals",
};

/**
 * Every tool's scope. A tool missing from this table can't be registered
 * (server.ts throws), so a new tool can't ship without a scope. The inventory
 * tools are added in phase D.
 */
export const TOOL_SCOPES: Record<string, Scope> = {
  find_products: SCOPES.read,
  get_stock_levels: SCOPES.read,
  list_low_stock: SCOPES.read,
  list_suppliers: SCOPES.read,
  get_inventory_overview: SCOPES.read,
  get_purchase_order: SCOPES.read,
  list_purchase_orders: SCOPES.read,
  get_order_draft: SCOPES.read,
  export_inventory: SCOPES.read,
  get_order_follow_up: SCOPES.read,
  get_company_playbook: SCOPES.read,
  list_my_companies: SCOPES.read,
  get_company_settings: SCOPES.read,

  record_stock_movement: SCOPES.write,
  create_purchase_order: SCOPES.write,
  submit_purchase_order: SCOPES.write,
  update_order_draft: SCOPES.write,
  save_draft_as_order: SCOPES.write,
  discard_order_draft: SCOPES.write,
  // The role check (a different manager, at or above the limit) is in inventory.ts.
  approve_purchase_order: SCOPES.write,
  receive_delivery: SCOPES.write,

  cancel_purchase_order: SCOPES.admin,
  update_company_playbook: SCOPES.admin,
  list_company_members: SCOPES.admin,
  update_company_settings: SCOPES.admin,
  invite_member: SCOPES.admin,
  remove_member: SCOPES.admin,
};
