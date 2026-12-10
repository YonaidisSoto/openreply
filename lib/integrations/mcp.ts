import { z } from "zod";
import { getCampaign, getCampaignStats, listCampaigns } from "./campaigns";
import { getFollowers, getPostMetrics, MAX_METRICS_LIMIT, parseMetricsLimit } from "./metrics";
import { requireScope, type ServiceContext } from "./auth";
import { ApiError } from "./http";

const idSchema = { type: "object", properties: { id: { type: "string", minLength: 1, maxLength: 100 } }, required: ["id"], additionalProperties: false };
const tools = [
  { name: "list_campaigns", description: "List up to 100 campaigns in this workspace; use get_campaign for complete settings and destination links.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_campaign", description: "Read campaign settings and ordered destination links. Missing links are null, not invented.", inputSchema: idSchema },
  { name: "get_campaign_stats", description: "Read aggregate send outcomes and raw link requests, not recipient conversions.", inputSchema: idSchema },
  { name: "get_post_metrics", description: "Read the Overview metrics of the most recent posts of each Instagram account (and Facebook Page, if connected): id, permalink, date, caption, type (reel/photo/carousel/video), views, reach, likes, comments, saved, shares, average watch time in seconds and skip rate in percent (reels only). Null means the platform does not report it.", inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: MAX_METRICS_LIMIT, default: 50, description: "Posts per account." } }, additionalProperties: false } },
  { name: "get_followers", description: "Read the current follower total of each connected account and its stored daily series (last 90 days).", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
];

export function listTools(context: ServiceContext) {
  if (!context.scopes.includes("campaigns:read")) return [];
  return tools.map(tool => ({ ...tool, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }));
}

export async function callTool(context: ServiceContext, name: string, args: unknown) {
  requireScope(context, "campaigns:read");
  if (name === "list_campaigns") {
    if (!z.object({}).strict().safeParse(args).success) throw new ApiError("Invalid tool arguments");
    return listCampaigns(context);
  }
  if (name === "get_post_metrics") {
    const input = z.object({ limit: z.number().int().optional() }).strict().safeParse(args);
    if (!input.success) throw new ApiError("Invalid tool arguments");
    return getPostMetrics(context, parseMetricsLimit(input.data.limit));
  }
  if (name === "get_followers") {
    if (!z.object({}).strict().safeParse(args).success) throw new ApiError("Invalid tool arguments");
    return getFollowers(context);
  }
  if (!tools.some(tool => tool.name === name)) throw new ApiError("Unknown tool", 404);
  const input = z.object({ id: z.string().min(1).max(100) }).strict().safeParse(args);
  if (!input.success) throw new ApiError("Campaign id required");
  return name === "get_campaign" ? getCampaign(context, input.data.id) : getCampaignStats(context, input.data.id);
}
