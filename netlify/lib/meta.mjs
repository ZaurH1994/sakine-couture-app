// Minimal Meta Graph API client. The token lives only in the Netlify secret META_ACCESS_TOKEN.
const env = (n) => (globalThis.Netlify && Netlify.env && Netlify.env.get(n)) || process.env[n] || "";
export const GRAPH = "https://graph.facebook.com/v23.0";
export const IG_USER_ID = "17841460610807336"; // @sakine_couture (not secret)

export async function graph(path, params = {}, method = "GET") {
  const token = env("META_ACCESS_TOKEN");
  if (!token) throw new Error("META_ACCESS_TOKEN is not set");
  const q = new URLSearchParams({ ...params, access_token: token });
  const url = method === "GET" ? `${GRAPH}/${path}?${q}` : `${GRAPH}/${path}`;
  const r = await fetch(url, method === "GET" ? {} : { method, body: q });
  const j = await r.json().catch(() => ({}));
  if (j.error) throw new Error(`Meta ${path}: ${j.error.message}`.replace(/access_token=[^&\s]+/g, "access_token=***"));
  return j;
}
