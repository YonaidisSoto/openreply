/**
 * Read-only Overview metrics over the service API: GET /api/v1/metrics,
 * GET /api/v1/followers and the MCP tools get_post_metrics / get_followers.
 * See MEJORAS.md.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  keys: { findUnique: vi.fn(), update: vi.fn() },
  accounts: { findMany: vi.fn() },
  snapshots: { upsert: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  eval: vi.fn(),
  media: vi.fn(),
  insights: vi.fn(),
  userInfo: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  prisma: { serviceKey: state.keys, instagramAccount: state.accounts, followerSnapshot: state.snapshots },
}));
vi.mock("ioredis", () => ({ default: class { status = "ready"; eval = state.eval; listenerCount() { return 1; } } }));
vi.mock("@/lib/instagram/provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/instagram/provider")>();
  return {
    ...actual,
    createInstagramContext: vi.fn(async (account: { instagramId: string }) => ({
      provider: "META", accessToken: "token", instagramId: account.instagramId, unifiedLogin: true,
    })),
    getAllUserMedia: state.media,
    getMediaInsights: state.insights,
    getUserInfo: state.userInfo,
  };
});

import { POST as mcp } from "../app/api/mcp/route";
import { GET as metricsRoute } from "../app/api/v1/metrics/route";
import { GET as followersRoute } from "../app/api/v1/followers/route";
import { getPostMetrics } from "../lib/integrations/metrics";

const token = `orp_${"a".repeat(43)}`;
const key = { id: "key", workspaceId: "workspace", scopes: ["campaigns:read"], expiresAt: new Date("2099-01-01"), revokedAt: null };
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
const instagram = {
  id: "acc_ig", instagramId: "ig_1", username: "maciel.fidelix", accessToken: "enc",
  provider: "META", metaLogin: "UNIFIED", workspaceId: "workspace", zernioAccountId: null,
};
const reel = {
  id: "reel_1", caption: "  Reel caption  ", media_type: "VIDEO", media_product_type: "REELS",
  timestamp: "2026-12-01T10:00:00+0000", permalink: "https://instagram.com/reel/1", like_count: 5, comments_count: 2,
};
const photo = {
  id: "photo_1", caption: "Photo", media_type: "IMAGE", media_product_type: "FEED",
  timestamp: "2026-11-30T10:00:00+0000", permalink: "https://instagram.com/p/2", like_count: 3, comments_count: 0,
};

function call(body: unknown) {
  return mcp(new Request("https://example.test/api/mcp", { method: "POST", headers, body: JSON.stringify(body) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("REDIS_URL", "redis://localhost:6379");
  vi.stubEnv("NEXTAUTH_URL", "https://example.test");
  state.keys.findUnique.mockResolvedValue(key);
  state.keys.update.mockResolvedValue(key);
  state.eval.mockResolvedValue(1);
  state.accounts.findMany.mockResolvedValue([instagram]);
  state.media.mockResolvedValue([reel, photo]);
  state.insights.mockImplementation(async ({ metrics }: { metrics: string[] }) => {
    if (metrics.includes("ig_reels_avg_watch_time")) return { ig_reels_avg_watch_time: 10836, reels_skip_rate: 59.6 };
    if (metrics.includes("follows")) return { follows: 4 };
    return { views: 60, reach: 43, saved: 1, shares: 2 };
  });
  state.userInfo.mockResolvedValue({ id: "ig_1", username: "maciel.fidelix", followers_count: 321 });
  state.snapshots.findMany.mockResolvedValue([
    { date: new Date("2026-12-09T00:00:00Z"), followersCount: 318 },
    { date: new Date("2026-12-10T00:00:00Z"), followersCount: 320 },
  ]);
});

describe("GET /api/v1/metrics and get_post_metrics", () => {
  it("returns each post with the Overview metrics, identical over REST and MCP", async () => {
    const response = await metricsRoute(new Request("https://example.test/api/v1/metrics", { headers }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const data = (await response.json()).data;

    expect(data.limit).toBe(50);
    expect(data.accounts[0].account).toEqual({ id: "acc_ig", username: "maciel.fidelix", platform: "instagram" });
    expect(data.accounts[0].posts[0]).toEqual({
      id: "reel_1", permalink: "https://instagram.com/reel/1", timestamp: "2026-12-01T10:00:00+0000",
      caption: "Reel caption", type: "reel", views: 60, reach: 43, likes: 5, comments: 2, saved: 1, shares: 2,
      avgWatchSeconds: 10.8, skipRatePercent: 59.6,
    });
    expect(data.accounts[0].posts[1]).toMatchObject({ type: "photo", avgWatchSeconds: null, skipRatePercent: null });

    const viaMcp = await call({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_post_metrics", arguments: {} } });
    expect(JSON.parse((await viaMcp.json()).result.content[0].text)).toEqual(data);
  });

  it("asks only for Instagram and Facebook accounts of the key's workspace", async () => {
    await getPostMetrics({ workspaceId: "workspace", keyId: "key", scopes: ["campaigns:read"] });
    const query = state.accounts.findMany.mock.calls[0][0];
    expect(query.where).toEqual({ workspaceId: "workspace", metaLogin: { not: "YOUTUBE" } });
    expect(query.select.accessToken).toBe(true);
  });

  it("applies limit and rejects invalid values", async () => {
    await metricsRoute(new Request("https://example.test/api/v1/metrics?limit=10", { headers }));
    expect(state.media).toHaveBeenCalledWith(expect.objectContaining({ max: 10 }));
    for (const limit of ["0", "101", "abc", "1.5"]) {
      const response = await metricsRoute(new Request(`https://example.test/api/v1/metrics?limit=${limit}`, { headers }));
      expect(response.status).toBe(400);
    }
    const viaMcp = await call({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_post_metrics", arguments: { limit: 500 } } });
    expect((await viaMcp.json()).result.isError).toBe(true);
  });

  it("keeps the other accounts when one fails, and never leaks the token", async () => {
    state.accounts.findMany.mockResolvedValue([
      instagram,
      { ...instagram, id: "acc_fb", instagramId: "page_1", username: "Maciel Page", metaLogin: "FACEBOOK_PAGE" },
    ]);
    state.media.mockResolvedValueOnce([reel]).mockRejectedValueOnce(new Error("Page unavailable"));
    const data = (await (await metricsRoute(new Request("https://example.test/api/v1/metrics", { headers }))).json()).data;
    expect(data.accounts[0].posts).toHaveLength(1);
    expect(data.accounts[1]).toMatchObject({ account: { platform: "facebook" }, posts: [], error: "Page unavailable" });
    expect(JSON.stringify(data)).not.toContain("enc");
  });

  it("requires the read scope and a key", async () => {
    state.keys.findUnique.mockResolvedValue({ ...key, scopes: [] });
    expect((await metricsRoute(new Request("https://example.test/api/v1/metrics", { headers }))).status).toBe(403);
    expect((await metricsRoute(new Request("https://example.test/api/v1/metrics"))).status).toBe(401);
  });
});

describe("GET /api/v1/followers and get_followers", () => {
  it("returns the current total and the daily series without writing", async () => {
    const response = await followersRoute(new Request("https://example.test/api/v1/followers", { headers }));
    expect(response.status).toBe(200);
    const data = (await response.json()).data;
    expect(data.accounts[0]).toEqual({
      account: { id: "acc_ig", username: "maciel.fidelix", platform: "instagram" },
      followers: 321,
      history: [
        { date: "2026-12-09", followers: 318, delta: null },
        { date: "2026-12-10", followers: 320, delta: 2 },
      ],
    });
    expect(state.snapshots.upsert).not.toHaveBeenCalled();

    const viaMcp = await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_followers", arguments: {} } });
    expect(JSON.parse((await viaMcp.json()).result.content[0].text)).toEqual(data);
  });

  it("falls back to the last stored total when the platform fails", async () => {
    state.userInfo.mockRejectedValue(new Error("API access blocked."));
    const data = (await (await followersRoute(new Request("https://example.test/api/v1/followers", { headers }))).json()).data;
    expect(data.accounts[0]).toMatchObject({ followers: 320, error: "API access blocked." });
  });
});
