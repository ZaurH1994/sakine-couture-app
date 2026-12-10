// Hourly: make sure the month never goes over the owner's limit.
import { guard } from "../lib/ads.mjs";
import { writer } from "../lib/ads-write.mjs";
import { movedAway } from "../lib/common.mjs";

export default async (req, context) => (await movedAway(context)) ? new Response("moved to the ZeStudio server") : new Response(await guard(context, writer).catch((e) => "error: " + e.message));

export const config = { schedule: "23 * * * *" };
