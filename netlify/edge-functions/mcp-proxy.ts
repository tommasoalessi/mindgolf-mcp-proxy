// Netlify Edge Function entrypoint: every path of the site goes through the proxy.
// All behaviour lives in ../../lib/proxy.ts so it can be tested outside Netlify.
import { handleProxyRequest } from "../../lib/proxy.ts";

export default (request: Request) => handleProxyRequest(request);

export const config = { path: "/*" };
