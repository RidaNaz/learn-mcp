/**
 * The network transport Better Auth's CIMD plugin uses to fetch a client's
 * Client ID Metadata Document (and its jwks_uri, if any).
 *
 * With CIMD, the client_id IS a URL that our server fetches, so a malicious
 * "client" could try to make our server fetch something it shouldn't (SSRF).
 * Better Auth's ready-made transport is Node-only: it resolves DNS once and
 * pins the connection to that address. Workers can't do that, so this one
 * applies the rules a Worker CAN enforce:
 *
 *  - HTTPS only, default port, no user:password in the URL
 *  - no IP-literal hosts and no localhost / .local / .internal names
 *  - redirects are refused (`redirect: "manual"`, and a 3xx is returned as-is)
 *  - a 5-second timeout and a 64 KB size limit
 *
 * What's left: a hostname that resolves to a private address (DNS rebinding).
 * On Workers that risk is small, because a Worker's outbound fetch goes out
 * through Cloudflare's network and cannot reach a private network behind it.
 */

const MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 5_000;

export function isAllowedMetadataUrl(url: URL): boolean {
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return false;
  const host = url.hostname.toLowerCase();
  // IPv4 or IPv6 literals: client IDs must be real domain names.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":") || host.startsWith("[")) return false;
  if (!host.includes(".")) return false;
  if (host === "localhost" || /\.(localhost|local|internal|lan|home|arpa)$/.test(host)) return false;
  return true;
}

export async function fetchClientMetadataResource(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (!isAllowedMetadataUrl(url)) {
    throw new Error(`Refusing to fetch client metadata from ${url.origin}: only public HTTPS domain names are allowed.`);
  }

  const response = await fetch(request, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  // A redirect is handed back unfollowed; the CIMD plugin treats it as a failure.
  if (response.status >= 300 && response.status < 400) return response;

  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_BYTES) throw new Error("Client metadata document is too large.");
  const body = await response.arrayBuffer();
  if (body.byteLength > MAX_BYTES) throw new Error("Client metadata document is too large.");
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
