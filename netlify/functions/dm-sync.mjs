// Hourly: read new Instagram DMs into the private cache and refresh statistics (read-only).
import { syncDMs } from "../lib/dm.mjs";
export default async (req, context) => {
  try { const s = await syncDMs(context); return new Response(`ok convs=${s.convs}`); }
  catch (e) { return new Response("error: " + e.message); }
};
export const config = { schedule: "7 * * * *" };
