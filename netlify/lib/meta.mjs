// Minimal Meta Graph API client. The token lives only in the Netlify secret META_ACCESS_TOKEN.
const env = (n) => (globalThis.Netlify && Netlify.env && Netlify.env.get(n)) || process.env[n] || "";
export const GRAPH = "https://graph.facebook.com/v23.0";
export const IG_USER_ID = "17841460610807336"; // @sakine_couture (not secret)

export const PAGE_ID = "557491734109866"; // Facebook Page "Sakineatelier"

// token: optional (e.g. the Page token needed for DMs); default = system-user token
export async function graph(path, params = {}, method = "GET", tokenOverride) {
  const token = tokenOverride || env("META_ACCESS_TOKEN");
  if (!token) throw new Error("META_ACCESS_TOKEN is not set");
  const q = new URLSearchParams({ ...params, access_token: token });
  const url = method === "GET" ? `${GRAPH}/${path}?${q}` : `${GRAPH}/${path}`;
  const r = await fetch(url, method === "GET" ? {} : { method, body: q });
  const j = await r.json().catch(() => ({}));
  if (j.error) throw new Error(`Meta ${path}: ${j.error.message}`.replace(/access_token=[^&\s]+/g, "access_token=***"));
  return j;
}

// Page token (needed for Instagram DMs), derived from the system-user token.
export async function pageToken() {
  const j = await graph(PAGE_ID, { fields: "access_token" });
  return j.access_token;
}
