// Hourly: read new Instagram DMs into the private cache and refresh statistics (read-only).
import { syncDMs } from "../lib/dm.mjs";
import { movedAway } from "../lib/common.mjs";
export default async (req, context) => {
  if (await movedAway(context)) return new Response("moved to the ZeStudio server");
  try { const s = await syncDMs(context); return new Response(`ok convs=${s.convs}`); }
  catch (e) { return new Response("error: " + e.message); }
};
export const config = { schedule: "7 * * * *" };
