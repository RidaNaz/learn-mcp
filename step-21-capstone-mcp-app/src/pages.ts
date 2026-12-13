/**
 * The few web pages a person sees while connecting Stockroom to Claude or
 * ChatGPT, plus the admin's company page and the invite page.
 *
 * They are plain server-rendered HTML with a little inline JavaScript that
 * calls Better Auth's own endpoints under /api/auth (same origin, so the
 * session cookie goes along). No framework, so every line can be read.
 *
 * Nothing user-supplied is ever put into the HTML on the server: the pages
 * fetch their data and insert it with textContent, which can't run scripts.
 * The Content-Security-Policy only allows this page's own inline script,
 * marked with a fresh nonce per response.
 */

const STYLE = `
  :root { color-scheme: light dark; --bg:#f7f7f5; --card:#fff; --text:#1d1d1b; --muted:#6b6b66; --accent:#1f6f5c; --border:#deded8; --error:#b3261e; }
  @media (prefers-color-scheme: dark) { :root { --bg:#161614; --card:#1f1f1d; --text:#ececea; --muted:#a3a39e; --accent:#5cc0a3; --border:#34342f; --error:#f2867d; } }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:var(--bg); color:var(--text); font:16px/1.5 system-ui, sans-serif; padding:16px; }
  main { width:100%; max-width:420px; background:var(--card); border:1px solid var(--border); border-radius:12px; padding:28px; }
  h1 { font-size:1.35rem; margin:0 0 4px; } p.sub { color:var(--muted); margin:0 0 20px; }
  label { display:block; font-size:.9rem; margin:12px 0 4px; }
  input[type=text], input[type=email], input[type=password] { width:100%; padding:10px 12px; border:1px solid var(--border); border-radius:8px; background:transparent; color:inherit; font:inherit; }
  button { margin-top:18px; width:100%; padding:11px; border:0; border-radius:8px; background:var(--accent); color:#fff; font:inherit; font-weight:600; cursor:pointer; }
  button.secondary { background:transparent; color:var(--text); border:1px solid var(--border); }
  button:disabled { opacity:.6; cursor:default; }
  .row { display:flex; gap:10px; } .row button { flex:1; }
  .error { color:var(--error); min-height:1.5em; margin-top:12px; font-size:.95rem; }
  .muted { color:var(--muted); font-size:.9rem; }
  .choice { display:flex; gap:10px; align-items:center; padding:10px 12px; border:1px solid var(--border); border-radius:8px; margin-top:8px; cursor:pointer; }
  ul { padding-left:20px; } code { word-break:break-all; }
  .brand { font-weight:700; color:var(--accent); letter-spacing:.02em; margin-bottom:14px; }
  a { color:var(--accent); }
`;

/** Shared helpers available to every page's script. */
const HELPERS = `
  const $ = (id) => document.getElementById(id);
  // The signed OAuth query Better Auth put on this page's URL, if any. Sending
  // it back lets the sign-in continue the connector's authorization.
  const oauthQuery = location.search.includes("sig=") ? location.search.slice(1) : undefined;
  async function api(path, body) {
    const res = await fetch("/api/auth" + path, body === undefined
      ? { credentials: "same-origin" }
      : { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && (data.message || data.error_description || data.error)) || ("Request failed (" + res.status + ")"));
    return data;
  }
  function follow(data) { if (data && data.url) { location.href = data.url; return true; } return false; }
  function showError(e) { $("error").textContent = e instanceof Error ? e.message : String(e); }
`;

function page(title: string, body: string, script: string): Response {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${STYLE}</style></head>
<body><main><div class="brand">Stockroom</div>${body}<div id="error" class="error" role="alert"></div></main>
<script nonce="${nonce}">${HELPERS}${script}</script></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  });
}

/** The sign-in form, shared by /sign-in and /invite/<id>. */
const SIGN_IN_FORM = `
  <form id="form">
    <div id="nameRow" hidden><label for="name">Your name</label><input id="name" type="text" autocomplete="name" maxlength="80"></div>
    <label for="email">Email</label><input id="email" type="email" autocomplete="email" required>
    <label for="password">Password</label><input id="password" type="password" autocomplete="current-password" minlength="10" required>
    <button id="submit" type="submit">Sign in</button>
  </form>
  <p class="muted" style="margin-top:14px"><a href="#" id="toggle">New here? Create an account</a></p>`;

const SIGN_IN_SCRIPT = (afterSignIn: string) => `
  let creating = false;
  $("toggle").onclick = (e) => {
    e.preventDefault(); creating = !creating;
    $("nameRow").hidden = !creating;
    $("password").autocomplete = creating ? "new-password" : "current-password";
    $("submit").textContent = creating ? "Create account" : "Sign in";
    $("toggle").textContent = creating ? "Already have an account? Sign in" : "New here? Create an account";
  };
  $("form").onsubmit = async (e) => {
    e.preventDefault(); $("submit").disabled = true; $("error").textContent = "";
    try {
      const email = $("email").value.trim(), password = $("password").value;
      const data = creating
        ? await api("/sign-up/email", { name: $("name").value.trim() || email.split("@")[0], email, password, oauth_query: oauthQuery })
        : await api("/sign-in/email", { email, password, oauth_query: oauthQuery });
      if (!follow(data)) { ${afterSignIn} }
    } catch (err) { showError(err); $("submit").disabled = false; }
  };`;

export function signInPage(): Response {
  return page(
    "Sign in · Stockroom",
    `<h1>Sign in to Stockroom</h1><p class="sub">Sign in to connect your company's stock and purchasing to your AI assistant.</p>${SIGN_IN_FORM}`,
    SIGN_IN_SCRIPT(`location.href = "/company";`),
  );
}

export function selectCompanyPage(): Response {
  return page(
    "Choose a company · Stockroom",
    `<h1>Which company is this for?</h1>
     <p class="sub">This connection will only see the stock and purchasing data of the company you choose. To use another company, connect again.</p>
     <form id="form"><div id="list" class="muted">Loading your companies…</div><button id="submit" type="submit" disabled>Continue</button></form>`,
    `
    (async () => {
      try {
        const orgs = await api("/organization/list");
        const list = $("list"); list.textContent = "";
        orgs.forEach((org, i) => {
          const label = document.createElement("label"); label.className = "choice";
          const input = document.createElement("input"); input.type = "radio"; input.name = "org"; input.value = org.id; input.checked = i === 0;
          const text = document.createElement("span"); text.textContent = org.name;
          label.append(input, text); list.append(label);
        });
        $("submit").disabled = orgs.length === 0;
        if (orgs.length === 0) list.textContent = "You don't belong to any company yet.";
      } catch (err) { showError(err); }
    })();
    $("form").onsubmit = async (e) => {
      e.preventDefault(); $("submit").disabled = true;
      try {
        const organizationId = document.querySelector("input[name=org]:checked").value;
        await api("/organization/set-active", { organizationId });
        follow(await api("/oauth2/continue", { postLogin: true, oauth_query: oauthQuery }));
      } catch (err) { showError(err); $("submit").disabled = false; }
    };`,
  );
}

export function consentPage(): Response {
  return page(
    "Allow access · Stockroom",
    `<h1 id="title">Allow access?</h1>
     <p class="sub" id="who">Loading…</p>
     <p>It will be able to <strong>read the stock data</strong> (products, suppliers and purchase orders) of:</p>
     <p><strong id="company">…</strong></p>
     <p class="muted">Read-only, as you. You can disconnect it at any time in your AI assistant's settings.</p>
     <p class="muted">After you allow it, you'll be sent back to <strong id="dest">…</strong>. If that isn't the app you're connecting, choose Deny.</p>
     <div class="row"><button id="deny" class="secondary" type="button">Deny</button><button id="allow" type="button">Allow</button></div>`,
    `
    const params = new URLSearchParams(location.search);
    (async () => {
      try {
        const [client, org] = await Promise.all([
          api("/oauth2/public-client?client_id=" + encodeURIComponent(params.get("client_id") || "")),
          api("/organization/get-full-organization").catch(() => null),
        ]);
        const name = client.client_name || "An app";
        $("title").textContent = "Allow " + name + "?";
        $("who").textContent = name + " wants to use Stockroom on your behalf.";
        $("company").textContent = org ? org.name : "your company";
        // Anyone can register a client and call it "Claude", so show where the
        // sign-in really goes: the redirect address can't be faked.
        try { $("dest").textContent = new URL(params.get("redirect_uri") || "").host; } catch { $("dest").textContent = "an unknown address"; }
      } catch (err) { showError(err); }
    })();
    async function answer(accept) {
      $("allow").disabled = $("deny").disabled = true;
      try { follow(await api("/oauth2/consent", { accept, oauth_query: oauthQuery })); }
      catch (err) { showError(err); $("allow").disabled = $("deny").disabled = false; }
    }
    $("allow").onclick = () => answer(true);
    $("deny").onclick = () => answer(false);`,
  );
}

/** For admins: see the members of the active company and create invite links. */
export function companyPage(): Response {
  return page(
    "Your company · Stockroom",
    `<div id="signedOut" hidden><h1>Not signed in</h1><p class="sub"><a href="/sign-in">Sign in</a> to manage your company.</p></div>
     <div id="signedIn" hidden>
       <h1 id="orgName">Your company</h1>
       <p class="sub">Signed in as <span id="me"></span>. Your role: <strong id="role"></strong>.</p>
       <label for="switch">Company</label>
       <select id="switch" style="width:100%;padding:10px;border-radius:8px;border:1px solid var(--border);background:transparent;color:inherit;font:inherit"></select>
       <h2 style="font-size:1.05rem;margin-top:22px">Members</h2><ul id="members"></ul>
       <div id="inviteBox" hidden>
         <h2 style="font-size:1.05rem">Invite a member</h2>
         <form id="invite"><label for="inviteEmail">Their email</label><input id="inviteEmail" type="email" required>
         <button type="submit">Create invite link</button></form>
         <p id="inviteResult" class="muted"></p>
       </div>
       <button id="signOut" class="secondary" type="button">Sign out</button>
     </div>`,
    `
    async function load() {
      const session = await api("/get-session").catch(() => null);
      if (!session) { $("signedOut").hidden = false; return; }
      $("signedIn").hidden = false;
      $("me").textContent = session.user.email;
      let orgs = await api("/organization/list");
      // A brand-new session has no active company yet: start in the first one.
      if (!session.session.activeOrganizationId && orgs.length) await api("/organization/set-active", { organizationId: orgs[0].id });
      const [org, active] = await Promise.all([api("/organization/get-full-organization"), api("/organization/get-active-member")]);
      const sel = $("switch"); sel.textContent = "";
      for (const o of orgs) { const opt = document.createElement("option"); opt.value = o.id; opt.textContent = o.name; opt.selected = org && o.id === org.id; sel.append(opt); }
      if (!org) return;
      $("orgName").textContent = org.name;
      $("role").textContent = active.role;
      const ul = $("members"); ul.textContent = "";
      for (const m of org.members) { const li = document.createElement("li"); li.textContent = m.user.name + " (" + m.user.email + ") · " + m.role; ul.append(li); }
      $("inviteBox").hidden = !/admin|owner/.test(active.role);
    }
    $("switch").onchange = async () => { try { await api("/organization/set-active", { organizationId: $("switch").value }); await load(); } catch (err) { showError(err); } };
    $("invite").onsubmit = async (e) => {
      e.preventDefault(); $("error").textContent = "";
      try {
        const inv = await api("/organization/invite-member", { email: $("inviteEmail").value.trim(), role: "member" });
        $("inviteResult").textContent = "Send this link to them (it works only for that email and expires in 48 hours): " + location.origin + "/invite/" + inv.id;
      } catch (err) { showError(err); }
    };
    $("signOut").onclick = async () => { await api("/sign-out", {}); location.href = "/sign-in"; };
    load().catch(showError);`,
  );
}

/** Accept an invitation: sign in (or create an account) with the invited email, then join. */
export function invitePage(invitationId: string): Response {
  // The ID only goes into the script as a JSON string, after a strict format check.
  const safeId = /^[A-Za-z0-9_-]{1,64}$/.test(invitationId) ? invitationId : "";
  return page(
    "Join a company · Stockroom",
    `<h1>Join a company on Stockroom</h1>
     <div id="signedOut" hidden><p class="sub">Sign in, or create an account, with the email address the invitation was sent to.</p>${SIGN_IN_FORM}</div>
     <div id="signedIn" hidden><p class="sub" id="details">Loading the invitation…</p><button id="accept" type="button">Join</button></div>`,
    `
    const invitationId = ${JSON.stringify(safeId)};
    async function showInvitation() {
      $("signedOut").hidden = true; $("signedIn").hidden = false;
      try {
        const inv = await api("/organization/get-invitation?id=" + encodeURIComponent(invitationId));
        $("details").textContent = "You're invited to join " + inv.organizationName + " as " + inv.role + ".";
      } catch (err) { $("accept").hidden = true; showError(err); }
    }
    $("accept").onclick = async () => {
      $("accept").disabled = true;
      try {
        const res = await api("/organization/accept-invitation", { invitationId });
        await api("/organization/set-active", { organizationId: res.invitation.organizationId });
        location.href = "/company";
      } catch (err) { showError(err); $("accept").disabled = false; }
    };
    ${SIGN_IN_SCRIPT("await showInvitation();")}
    (async () => {
      const session = await api("/get-session").catch(() => null);
      if (session) await showInvitation(); else $("signedOut").hidden = false;
    })();`,
  );
}
