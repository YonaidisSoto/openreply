/**
 * Per-post metrics: the numbers the Overview page shows, shared with the
 * read-only API (GET /api/v1/metrics, MCP get_post_metrics) so both report the
 * same figures.
 *
 * Read only: it calls the platform's read endpoints and writes nothing.
 */
import {
  getMediaInsights,
  PermissionError,
  type InstagramContext,
  type InstagramMedia,
} from "@/lib/instagram/provider";

// How many insight requests to run at once.
const INSIGHTS_CONCURRENCY = 8;

// The extra metrics (watch time, skip rate, follows) cost a second request per
// post, so only the most recent posts get them: enough to compare recent
// content without doubling the calls (and the time) for "all time".
export const EXTRA_INSIGHTS_LIMIT = 50;

export type PostKind = "reel" | "photo" | "carousel" | "video";

export interface PostMetrics {
  id: string;
  /** Full caption; null when the post has none. */
  caption: string | null;
  permalink: string | null;
  thumbnailUrl: string | null;
  /** Raw platform type, as the Overview table has always shown it. */
  mediaType: string;
  kind: PostKind;
  timestamp: string;
  views: number | null;
  reach: number | null;
  likes: number;
  comments: number;
  saved: number | null;
  shares: number | null;
  /** Reels: average watch time in seconds. */
  avgWatchSeconds: number | null;
  /** Reels: percent of plays skipped in the first 3 seconds. */
  skipRate: number | null;
  /** Photos and carousels: accounts that followed from the post. */
  follows: number | null;
}

/** Map over items with a bounded number of in-flight async operations. */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index], index);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () =>
    worker()
  );
  await Promise.all(workers);
  return results;
}

function isVideoLike(media: InstagramMedia): boolean {
  return media.media_product_type === "REELS" || media.media_type === "VIDEO";
}

export function postKind(media: InstagramMedia): PostKind {
  if (media.media_product_type === "REELS") return "reel";
  if (media.media_type === "CAROUSEL_ALBUM") return "carousel";
  if (media.media_type === "VIDEO") return "video";
  return "photo";
}

/**
 * Insights for each media, in the order given. Likes and comments come with
 * the media itself; views, reach, saved and shares need the insights
 * permission and degrade to null without it. The extras (watch time, skip
 * rate, follows) are a second, separate request, so a metric the platform
 * refuses never takes the core numbers down with it.
 */
export async function collectPostMetrics({
  account,
  context,
  media,
}: {
  account: { provider: "META" | "ZERNIO"; metaLogin: string };
  context: InstagramContext;
  media: InstagramMedia[];
}): Promise<{ posts: PostMetrics[]; insightsAvailable: boolean }> {
  let insightsAvailable = false;
  let permissionDenied = false;

  const insights = await mapWithConcurrency(media, INSIGHTS_CONCURRENCY, async (m) => {
    const metrics = isVideoLike(m)
      ? ["views", "reach", "saved", "shares", "total_interactions"]
      : ["reach", "saved", "shares", "total_interactions"];
    try {
      const data = await getMediaInsights({ context, mediaId: m.id, metrics });
      insightsAvailable = true;
      return data;
    } catch (err) {
      if (err instanceof PermissionError) permissionDenied = true;
      return null;
    }
  });

  // Each extra exists for one product type only: watch time and skip rate for
  // REELS, follows for FEED posts (photos and carousels). Only Instagram
  // accounts (not a Facebook Page or YouTube channel) have them.
  const extrasSupported =
    account.provider === "META" &&
    account.metaLogin !== "FACEBOOK_PAGE" &&
    account.metaLogin !== "YOUTUBE" &&
    insightsAvailable &&
    !permissionDenied;
  const extras = await mapWithConcurrency(media, INSIGHTS_CONCURRENCY, async (m, index) => {
    if (!extrasSupported || index >= EXTRA_INSIGHTS_LIMIT) return null;
    const metrics =
      m.media_product_type === "REELS"
        ? ["ig_reels_avg_watch_time", "reels_skip_rate"]
        : m.media_product_type === "FEED"
          ? ["follows"]
          : null;
    if (!metrics) return null;
    try {
      return await getMediaInsights({ context, mediaId: m.id, metrics });
    } catch {
      // Try each metric alone, so one refused metric keeps the other.
      if (metrics.length === 1) return null;
      const parts = await Promise.all(
        metrics.map((metric) =>
          getMediaInsights({ context, mediaId: m.id, metrics: [metric] }).catch(() => null)
        )
      );
      return Object.assign({}, ...parts.filter(Boolean));
    }
  });

  const posts = media.map((m, i): PostMetrics => {
    const ins = insights[i];
    const extra = extras[i];
    const watchMs = extra?.ig_reels_avg_watch_time;
    return {
      id: m.id,
      caption: m.caption?.trim() || null,
      permalink: m.permalink ?? null,
      thumbnailUrl: m.thumbnail_url ?? m.media_url ?? null,
      mediaType: m.media_product_type ?? m.media_type,
      kind: postKind(m),
      timestamp: m.timestamp,
      views: ins?.views ?? null,
      reach: ins?.reach ?? null,
      likes: m.like_count ?? 0,
      comments: m.comments_count ?? 0,
      saved: ins?.saved ?? null,
      shares: ins?.shares ?? null,
      // Instagram reports milliseconds; one decimal of a second is plenty.
      avgWatchSeconds: typeof watchMs === "number" ? Math.round(watchMs / 100) / 10 : null,
      skipRate: typeof extra?.reels_skip_rate === "number" ? extra.reels_skip_rate : null,
      follows: typeof extra?.follows === "number" ? extra.follows : null,
    };
  });

  return { posts, insightsAvailable: insightsAvailable && !permissionDenied };
}
