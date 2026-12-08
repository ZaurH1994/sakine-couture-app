// Every 5 minutes: send previews 15 min before a slot, publish at the slot unless rejected.
import { tick } from "../lib/stories.mjs";

export default async (req, context) => new Response(await tick(context).catch((e) => "error: " + e.message));

export const config = { schedule: "*/5 * * * *" };
