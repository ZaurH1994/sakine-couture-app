// Every 5 minutes: send previews 15 min before a slot, publish at the slot unless rejected.
import { tick } from "../lib/stories.mjs";
import { movedAway } from "../lib/common.mjs";

export default async (req, context) => (await movedAway(context)) ? new Response("moved to the ZeStudio server") : new Response(await tick(context).catch((e) => "error: " + e.message));

export const config = { schedule: "*/5 * * * *" };
