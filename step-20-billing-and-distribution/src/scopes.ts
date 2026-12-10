/**
 * Step 16: OAuth scopes per tool (least privilege for the TOKEN).
 *
 * Two independent checks decide whether a call may run (book lesson 18.4):
 *  - the SCOPE: what this person allowed this app (Claude, ChatGPT…) to do
 *    when they consented. It's in the signed token, and MCP SDK v2's
 *    `requireScopes` checks it before the tool runs. A missing scope gets an
 *    HTTP 403 `insufficient_scope` challenge naming the scope, so the client
 *    can ask the user for more (step-up).
 *  - the ROLE: what this person may do in this company (admin or member).
 *    `requireScopes` knows nothing about it, so the tools still check
 *    `tenant.role`, read from D1 on every request.
 *
 * A token for a member can carry company:admin and still be refused (role). An
 * admin's token without company:admin is refused too (scope).
 */
export const SCOPES = {
  /** Read the company's sales data, settings, playbook and events. */
  read: "sales:read",
  /** Create orders, drafts, imports, reports and event subscriptions. */
  write: "sales:write",
  /** Admin-only work: members, policies, settings, playbook, approvals and imports. */
  admin: "company:admin",
} as const;

export type Scope = (typeof SCOPES)[keyof typeof SCOPES];
export const MCP_SCOPES: Scope[] = [SCOPES.read, SCOPES.write, SCOPES.admin];

/** Plain-language lines for the consent page. */
export const SCOPE_DESCRIPTIONS: Record<Scope, string> = {
  "sales:read": "Read your company's sales, settings and events",
  "sales:write": "Create orders, drafts, imports and reports",
  "company:admin": "Admin tasks (only if you are an admin): members, policies, settings",
};

/**
 * Every tool's scope. A tool missing from this table can't be registered
 * (server.ts throws), so a new tool can't ship without a scope.
 */
export const TOOL_SCOPES: Record<string, Scope> = {
  describe_schema: SCOPES.read,
  answer_business_question: SCOPES.read,
  compare_designs: SCOPES.read,
  list_orders: SCOPES.read,
  get_order: SCOPES.read,
  get_sales_summary: SCOPES.read,
  get_dashboard_overview: SCOPES.read,
  get_sales_forecast: SCOPES.read,
  get_my_workspace_status: SCOPES.read,
  get_my_plan: SCOPES.read,
  get_monthly_usage: SCOPES.read,
  upgrade_plan: SCOPES.admin,
  view_draft: SCOPES.read,
  get_import_status: SCOPES.read,
  get_report_status: SCOPES.read,
  list_recent_events: SCOPES.read,
  open_order_form: SCOPES.read,
  search_sales_policy: SCOPES.read,
  find_products: SCOPES.read,
  list_my_companies: SCOPES.read,
  get_company_settings: SCOPES.read,
  get_company_playbook: SCOPES.read,

  create_order: SCOPES.write,
  add_to_draft: SCOPES.write,
  clear_draft: SCOPES.write,
  submit_draft: SCOPES.write,
  start_sales_report: SCOPES.write,
  generate_sales_report: SCOPES.write,
  confirm_sales_report: SCOPES.write,

  bulk_import_orders: SCOPES.admin,
  approve_report: SCOPES.admin,
  list_company_members: SCOPES.admin,
  add_policy_document: SCOPES.admin,
  update_company_settings: SCOPES.admin,
  update_company_playbook: SCOPES.admin,
  invite_member: SCOPES.admin,
  remove_member: SCOPES.admin,
};
