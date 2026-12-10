/**
 * Read-only Overview metrics for service keys: GET /api/v1/metrics (MCP
 * get_post_metrics) and GET /api/v1/followers (MCP get_followers).
 *
 * Same numbers as the Overview page, through the same code. Nothing here
 * writes: unlike the Overview page, reading followers does not record a
 * snapshot; the daily cron and the Overview page keep the history filled.
 */
import { prisma } from "@/lib/db/client";
import {
  createInstagramContext,
  getAllUserMedia,
  getUserInfo,
  hasInstagramCredentials,
} from "@/lib/instagram/provider";
import { collectPostMetrics } from "@/lib/reports/post-metrics";
import { getFollowerHistory } from "@/lib/reports/follower-history";
import { ApiError } from "./http";
import { requireScope, type ServiceContext } from "./auth";

export const DEFAULT_METRICS_LIMIT = 50;
// Each post costs up to two insight requests; keep one call well inside the
// platform's rate limits and the serverless time budget.
export const MAX_METRICS_LIMIT = 100;

const accountSelect = {
  id: true, instagramId: true, username: true, accessToken: true,
  provider: true, metaLogin: true, workspaceId: true, zernioAccountId: true,
} as const;

type Platform = "instagram" | "facebook" | "youtube";

function platformOf(metaLogin: string): Platform {
  if (metaLogin === "FACEBOOK_PAGE") return "facebook";
  if (metaLogin === "YOUTUBE") return "youtube";
  return "instagram";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 300) : "Unavailable";
}

export function parseMetricsLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return DEFAULT_METRICS_LIMIT;
  const limit = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_METRICS_LIMIT) {
    throw new ApiError(`limit must be an integer from 1 to ${MAX_METRICS_LIMIT}`);
  }
  return limit;
}

/**
 * The most recent posts of each Instagram account, and of each Facebook Page
 * when one is connected, with the Overview metrics. A metric the platform
 * does not report for that post is null, never 0.
 */
export async function getPostMetrics(context: ServiceContext, limit = DEFAULT_METRICS_LIMIT) {
  requireScope(context, "campaigns:read");
  const accounts = await prisma.instagramAccount.findMany({
    where: { workspaceId: context.workspaceId, metaLogin: { not: "YOUTUBE" } },
    orderBy: [{ metaLogin: "asc" }, { connectedAt: "desc" }],
    select: accountSelect,
  });

  const results = [];
  for (const account of accounts) {
    const base = { id: account.id, username: account.username, platform: platformOf(account.metaLogin) };
    if (!hasInstagramCredentials(account)) {
      results.push({ account: base, insightsAvailable: false, posts: [], error: "Account has no credentials" });
      continue;
    }
    try {
      const platformContext = await createInstagramContext(account);
      const media = await getAllUserMedia({ context: platformContext, max: limit });
      const { posts, insightsAvailable } = await collectPostMetrics({ account, context: platformContext, media });
      results.push({
        account: base,
        insightsAvailable,
        posts: posts.map((p) => ({
          id: p.id, permalink: p.permalink, timestamp: p.timestamp, caption: p.caption, type: p.kind,
          views: p.views, reach: p.reach, likes: p.likes, comments: p.comments, saved: p.saved, shares: p.shares,
          avgWatchSeconds: p.avgWatchSeconds, skipRatePercent: p.skipRate,
        })),
      });
    } catch (error) {
      // One account failing (an expired token, a platform outage) must not
      // hide the others.
      results.push({ account: base, insightsAvailable: false, posts: [], error: errorText(error) });
    }
  }

  return {
    limit,
    accounts: results,
    note: "avgWatchSeconds and skipRatePercent are reported for reels only, and only for the 50 most recent posts of an account. Null means the platform does not report that metric for the post.",
  };
}

/**
 * Current follower total of every connected account (subscribers for a
 * YouTube channel) and the stored daily series of the last 90 days.
 */
export async function getFollowers(context: ServiceContext) {
  requireScope(context, "campaigns:read");
  const accounts = await prisma.instagramAccount.findMany({
    where: { workspaceId: context.workspaceId },
    orderBy: [{ metaLogin: "asc" }, { connectedAt: "desc" }],
    select: accountSelect,
  });

  const results = [];
  for (const account of accounts) {
    const base = { id: account.id, username: account.username, platform: platformOf(account.metaLogin) };
    const history = await getFollowerHistory(account.id);
    let followers: number | null = history.at(-1)?.followers ?? null;
    let error: string | undefined;
    if (account.provider !== "ZERNIO" && hasInstagramCredentials(account)) {
      try {
        const info = await getUserInfo({ context: await createInstagramContext(account) });
        if (typeof info.followers_count === "number") followers = info.followers_count;
      } catch (e) {
        // Fall back to the last stored total.
        error = errorText(e);
      }
    }
    results.push({ account: base, followers, history, ...(error ? { error } : {}) });
  }

  return {
    accounts: results,
    note: "history is one stored total per day (ascending, last 90 days); delta is the change from the previous stored day.",
  };
}
