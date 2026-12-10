/**
 * YouTube channels — the YouTube branches of the Meta client and the mapping
 * in lib/youtube/client.ts. See MEJORAS.md (YouTube).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getConversations,
  getRecentMediaComments,
  getUserFollowStatus,
  getUserInfo,
  getUserMedia,
  PermissionError,
  RateLimitError,
  sendCommentReply,
  sendPrivateReply,
  subscribeInstagramAccountToWebhooks,
  TokenExpiredError,
} from "../lib/meta/client";
import { accountDisplayName } from "../lib/account-label";

let tokenCounter = 0;
const fetchMock = vi.fn();

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("YouTube client", () => {
  // A fresh refresh token per test, so the in-memory access token cache
  // never carries over between tests.
  let channel: { accessToken: string; youtube: true };

  beforeEach(() => {
    vi.stubEnv("YOUTUBE_CLIENT_ID", "123-abc.apps.googleusercontent.com");
    vi.stubEnv("YOUTUBE_CLIENT_SECRET", "GOCSPX-secret");
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    channel = { accessToken: `refresh_${++tokenCounter}`, youtube: true };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function withAccessToken(...bodies: unknown[]) {
    fetchMock.mockResolvedValueOnce(
      respond({ access_token: "ya29.token", expires_in: 3600 })
    );
    for (const body of bodies) fetchMock.mockResolvedValueOnce(respond(body));
  }

  it("maps comment threads onto Instagram comments, with the channel's replies", async () => {
    withAccessToken({
      items: [
        {
          id: "thread_1",
          snippet: {
            topLevelComment: {
              id: "thread_1",
              snippet: {
                textOriginal: "GUIA please",
                authorDisplayName: "@ana",
                authorChannelId: { value: "UC_ana" },
                publishedAt: new Date().toISOString(),
              },
            },
          },
          replies: {
            comments: [
              { id: "reply_1", snippet: { authorChannelId: { value: "UC_me" } } },
            ],
          },
        },
      ],
    });

    const comments = await getRecentMediaComments(channel, "video_1", 0);

    expect(comments).toEqual([
      {
        id: "thread_1",
        text: "GUIA please",
        timestamp: expect.any(String),
        from: { id: "UC_ana", username: "ana" },
        replies: { data: [{ id: "reply_1", from: { id: "UC_me" } }] },
      },
    ]);
    const [tokenUrl, tokenInit] = fetchMock.mock.calls[0];
    expect(tokenUrl).toBe("https://oauth2.googleapis.com/token");
    expect(String(tokenInit.body)).toContain("grant_type=refresh_token");
    const listUrl = new URL(fetchMock.mock.calls[1][0]);
    expect(listUrl.pathname).toBe("/youtube/v3/commentThreads");
    expect(listUrl.searchParams.get("videoId")).toBe("video_1");
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("Bearer ya29.token");
  });

  it("reuses the access token across calls", async () => {
    withAccessToken({ items: [] }, { items: [] });
    await getRecentMediaComments(channel, "v1", 0);
    await getRecentMediaComments(channel, "v2", 0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("replies in the comment thread", async () => {
    withAccessToken({ id: "new_reply" });
    await expect(sendCommentReply(channel, "thread_1", "Link in the description")).resolves.toEqual({
      id: "new_reply",
    });
    const [url, init] = fetchMock.mock.calls[1];
    expect(new URL(url).pathname).toBe("/youtube/v3/comments");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      snippet: { parentId: "thread_1", textOriginal: "Link in the description" },
    });
  });

  it("lists uploads from the uploads playlist, with counts", async () => {
    withAccessToken(
      {
        items: [
          {
            snippet: { title: "My video", thumbnails: { medium: { url: "thumb" } } },
            contentDetails: { videoId: "vid_1", videoPublishedAt: "2026-12-01T00:00:00Z" },
          },
        ],
      },
      { items: [{ id: "vid_1", statistics: { likeCount: "4", commentCount: "2" } }] }
    );

    const media = await getUserMedia(channel, 5, "UCabc");

    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get("playlistId")).toBe("UUabc");
    expect(media).toEqual([
      {
        id: "vid_1",
        caption: "My video",
        media_type: "VIDEO",
        thumbnail_url: "thumb",
        timestamp: "2026-12-01T00:00:00Z",
        permalink: "https://www.youtube.com/watch?v=vid_1",
        like_count: 4,
        comments_count: 2,
      },
    ]);
  });

  it("reads the channel as a profile", async () => {
    withAccessToken({
      items: [
        {
          id: "UCabc",
          snippet: { title: "Maciel soto Ia", customUrl: "@macielsotoia" },
          statistics: { subscriberCount: "120" },
        },
      ],
    });
    await expect(getUserInfo(channel, "UCabc")).resolves.toMatchObject({
      id: "UCabc",
      user_id: "UCabc",
      username: "macielsotoia",
      name: "Maciel soto Ia",
      followers_count: 120,
    });
  });

  it("maps Google errors onto the error classes the worker understands", async () => {
    fetchMock.mockResolvedValueOnce(respond({ access_token: "t", expires_in: 3600 }));
    fetchMock.mockResolvedValueOnce(
      respond({ error: { code: 403, message: "quota", errors: [{ reason: "quotaExceeded" }] } }, 403)
    );
    await expect(sendCommentReply(channel, "c", "hi")).rejects.toBeInstanceOf(RateLimitError);

    fetchMock.mockResolvedValueOnce(
      respond({ error: { code: 403, message: "disabled", errors: [{ reason: "commentsDisabled" }] } }, 403)
    );
    await expect(getRecentMediaComments(channel, "v", 0)).rejects.toBeInstanceOf(PermissionError);
  });

  it("asks to reconnect when Google refuses the refresh token", async () => {
    fetchMock.mockResolvedValueOnce(respond({ error: "invalid_grant" }, 400));
    await expect(getRecentMediaComments(channel, "v", 0)).rejects.toBeInstanceOf(TokenExpiredError);
  });

  it("never sends a private message, follow check or webhook call", async () => {
    await expect(sendPrivateReply(channel, "UCabc", "c", "hi")).rejects.toBeInstanceOf(PermissionError);
    await expect(getUserFollowStatus(channel, "UC_ana")).resolves.toBeNull();
    await expect(getConversations(channel, "UCabc")).resolves.toEqual([]);
    await expect(subscribeInstagramAccountToWebhooks("UCabc", channel)).resolves.toEqual({
      success: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("YouTube account label", () => {
  it("names the channel", () => {
    expect(accountDisplayName({ username: "macielsotoia", metaLogin: "YOUTUBE" })).toBe(
      "YouTube · macielsotoia"
    );
  });
});
