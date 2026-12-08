// Hourly: make sure the month never goes over the owner's limit.
import { guard } from "../lib/ads.mjs";
import { writer } from "../lib/ads-write.mjs";

export default async (req, context) => new Response(await guard(context, writer).catch((e) => "error: " + e.message));

export const config = { schedule: "23 * * * *" };
