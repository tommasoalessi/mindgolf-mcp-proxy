/**
 * MindGolf connector proxy for `mcp.mindgolf.ai`.
 *
 * Why: Claude and ChatGPT show the favicon of the host in the connector address as the
 * connector icon (MCP has no icon field). Serving the connector from a MindGolf host shows
 * the MindGolf mark and a MindGolf address.
 *
 * Runtime-neutral (web-standard Request/Response/fetch only, no secret, no environment
 * variable). Netlify limits respected: the only bodies ever read are the two small JSON
 * metadata documents; connector requests and replies are passed through as streams.
 */

// The real MCP endpoint (backend function) and its sign-in server.
export const UPSTREAM = "https://pxijuzczrboqxcajiglg.supabase.co/functions/v1/mcp";
export const AUTH_SERVER_METADATA =
  "https://pxijuzczrboqxcajiglg.supabase.co/auth/v1/.well-known/oauth-authorization-server";
// Where the MindGolf favicon and site live.
export const BRAND_ORIGIN = "https://mindgolf.ai";
// Path of the connector on the branded host.
export const MCP_PATH = "/mcp";
export const METADATA_PATH = "/.well-known/oauth-protected-resource";
export const UPSTREAM_METADATA = `${UPSTREAM}${METADATA_PATH}`;

const ICON_PATHS = ["/favicon.ico", "/icon.png", "/apple-touch-icon.png"];
const PUBLIC_JSON_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "public, max-age=300",
  "Access-Control-Allow-Origin": "*",
};

/** `https://<host>` of the address the caller used, so each host announces itself. */
export function publicOrigin(requestUrl: string): string {
  return `https://${new URL(requestUrl).host}`;
}

/**
 * Protected-resource metadata: same content as the backend, but announcing the host the
 * caller used. The backend address keeps announcing itself, so older connections stay valid.
 */
export function rewriteProtectedResourceMetadata<T extends Record<string, unknown>>(
  metadata: T,
  origin: string,
): T & { resource: string } {
  return { ...metadata, resource: `${origin}${MCP_PATH}` };
}

/** "Sign in" replies point at the metadata address: make it the caller's host. */
export function rewriteWwwAuthenticate(challenge: string, origin: string): string {
  return challenge.split(UPSTREAM_METADATA).join(`${origin}${METADATA_PATH}`);
}

/** Reply headers for a connector call: untouched except the sign-in challenge. */
export function rewriteResponseHeaders(upstream: Headers, origin: string): Headers {
  const headers = new Headers(upstream);
  const challenge = headers.get("WWW-Authenticate");
  if (challenge) headers.set("WWW-Authenticate", rewriteWwwAuthenticate(challenge, origin));
  return headers;
}

/** Request headers sent on to the connector: everything (Authorization included) but Host. */
export function forwardRequestHeaders(request: Headers, host: string): Headers {
  const headers = new Headers(request);
  headers.delete("host");
  headers.set("X-Forwarded-Host", host);
  headers.set("X-Forwarded-Proto", "https");
  return headers;
}

function corsPreflight(request: Request): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers") ?? "*",
      "Access-Control-Max-Age": "86400",
    },
  });
}

export async function handleProxyRequest(
  request: Request,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(request.url);
  const origin = publicOrigin(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const isRead = request.method === "GET" || request.method === "HEAD";

  // Branding: the assistant shows this host's favicon as the connector icon.
  if (isRead && ICON_PATHS.includes(path)) {
    const icon = await fetchImpl(`${BRAND_ORIGIN}/favicon.ico`);
    return new Response(icon.body, {
      status: icon.status,
      headers: {
        "Content-Type": icon.headers.get("Content-Type") ?? "image/x-icon",
        "Cache-Control": "public, max-age=86400",
      },
    });
  }

  const isResourceMetadata = path === METADATA_PATH || path === `${METADATA_PATH}${MCP_PATH}`;
  const isAuthServerMetadata = path.startsWith("/.well-known/oauth-authorization-server");

  // Browser-based clients ask permission first; the metadata documents are public.
  if (request.method === "OPTIONS" && (isResourceMetadata || isAuthServerMetadata)) {
    return corsPreflight(request);
  }

  if (request.method === "GET" && isResourceMetadata) {
    const upstream = await fetchImpl(UPSTREAM_METADATA, { headers: { accept: "application/json" } });
    if (!upstream.ok) {
      return new Response(upstream.body, { status: upstream.status, headers: upstream.headers });
    }
    const metadata = rewriteProtectedResourceMetadata(await upstream.json(), origin);
    return new Response(JSON.stringify(metadata), { headers: PUBLIC_JSON_HEADERS });
  }

  // Some assistants look for the sign-in server's description on the connector host.
  // The sign-in server itself is unchanged; its public description is passed through as is.
  if (request.method === "GET" && isAuthServerMetadata) {
    const upstream = await fetchImpl(AUTH_SERVER_METADATA, { headers: { accept: "application/json" } });
    return new Response(upstream.body, { status: upstream.status, headers: PUBLIC_JSON_HEADERS });
  }

  // A person opening the address in a browser is sent to the guide.
  const accept = request.headers.get("accept") ?? "";
  if (
    request.method === "GET" &&
    (path === "/" || path === MCP_PATH) &&
    !accept.includes("text/event-stream") &&
    accept.includes("text/html")
  ) {
    return new Response(null, { status: 302, headers: { Location: `${BRAND_ORIGIN}/personal-ai` } });
  }

  if (path !== "/" && path !== MCP_PATH) {
    return new Response("Not found", { status: 404 });
  }

  // The connector itself: method (OPTIONS included, so the connector answers its own CORS
  // preflight), headers and body go through untouched, and the reply is streamed, never
  // buffered (MCP uses Streamable HTTP / SSE).
  const upstream = await fetchImpl(`${UPSTREAM}${url.search}`, {
    method: request.method,
    headers: forwardRequestHeaders(request.headers, url.host),
    body: isRead ? undefined : request.body,
    redirect: "manual",
    duplex: "half",
  } as RequestInit);

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: rewriteResponseHeaders(upstream.headers, origin),
  });
}
