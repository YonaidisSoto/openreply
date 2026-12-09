/**
 * Facebook Pages — webhook parsing and the Page branches of the Meta client.
 * See MEJORAS.md (Facebook Pages).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseCommentEvents,
  parseMessageEvents,
  parsePostbackEvents,
} from "../lib/meta/webhook";
import {
  getRecentMediaComments,
  getSystemUserPages,
  getUserFollowStatus,
  getUserInfo,
  getUserMedia,
  getMediaInsights,
  PermissionError,
  sendCommentReply,
  sendPrivateReply,
  subscribeInstagramAccountToWebhooks,
} from "../lib/meta/client";

const PAGE = { accessToken: "page_token", facebookPage: true } as const;

function feedChange(value: Record<string, unknown>) {
  return {
    object: "page",
    entry: [{ id: "page_1", time: 1, changes: [{ field: "feed", value }] }],
  };
}

describe("Facebook Page webhooks", () => {
  it("parses a new comment on a Page post", () => {
    const events = parseCommentEvents(
      feedChange({
        item: "comment",
        verb: "add",
        comment_id: "post_1_c1",
        post_id: "page_1_post_1",
        message: "GUIA por favor",
        from: { id: "person_9", name: "Ana" },
      })
    );
    expect(events).toEqual([
      {
        instagramAccountId: "page_1",
        commentId: "post_1_c1",
        commentText: "GUIA por favor",
        commenterId: "person_9",
        commenterName: "Ana",
        mediaId: "page_1_post_1",
      },
    ]);
  });

  it("ignores the Page's own comments, edits, removals and other feed items", () => {
    const base = {
      comment_id: "c",
      post_id: "p",
      message: "GUIA",
      from: { id: "person_9" },
    };
    for (const value of [
      { ...base, item: "comment", verb: "add", from: { id: "page_1" } },
      { ...base, item: "comment", verb: "edited" },
      { ...base, item: "comment", verb: "remove" },
      { ...base, item: "reaction", verb: "add" },
      { ...base, item: "status", verb: "add" },
    ]) {
      expect(parseCommentEvents(feedChange(value))).toEqual([]);
    }
  });

  it("does not read Instagram comment changes as Page comments", () => {
    expect(
      parseCommentEvents({
        object: "page",
        entry: [
          {
            id: "page_1",
            time: 1,
            changes: [
              {
                field: "comments",
                value: { id: "c", text: "GUIA", from: { id: "x" }, media: { id: "m" } },
              },
            ],
          },
        ],
      })
    ).toEqual([]);
  });

  it("parses Messenger DMs and button taps on a Page", () => {
    const payload = {
      object: "page",
      entry: [
        {
          id: "page_1",
          time: 1,
          messaging: [
            { sender: { id: "psid_1" }, message: { mid: "m1", text: "GUIA" } },
            { sender: { id: "psid_2" }, postback: { payload: "reveal:abc", mid: "m2" } },
          ],
        },
      ],
    };
    expect(parseMessageEvents(payload)).toEqual([
      {
        instagramAccountId: "page_1",
        messageId: "m1",
        messageText: "GUIA",
        senderId: "psid_1",
      },
    ]);
    expect(parsePostbackEvents(payload)).toEqual([
      { instagramAccountId: "page_1", userId: "psid_2", payload: "reveal:abc", mid: "m2" },
    ]);
  });
});

describe("Meta client — Facebook Page branches", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubEnv("META_GRAPH_API_VERSION", "v25.0");
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function respond(body: unknown) {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      url: "https://graph.facebook.com/v25.0/x",
      json: async () => body,
    });
  }

  function calledUrl(i = 0): URL {
    return new URL(String(fetchMock.mock.calls[i][0]));
  }

  it("replies to a comment with a comment on the comment", async () => {
    respond({ id: "reply_1" });
    await sendCommentReply(PAGE, "c1", "¡Te lo envié por privado!");
    expect(calledUrl().href).toBe("https://graph.facebook.com/v25.0/c1/comments");
  });

  it("sends the private reply through the Page's messages endpoint", async () => {
    respond({ recipient_id: "r", message_id: "m" });
    await sendPrivateReply(PAGE, "page_1", "c1", "Aquí tienes");
    expect(calledUrl().href).toBe("https://graph.facebook.com/v25.0/page_1/messages");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      recipient: { comment_id: "c1" },
      message: { text: "Aquí tienes" },
    });
  });

  it("maps Page comments onto the Instagram comment shape", async () => {
    const now = new Date().toISOString();
    respond({
      data: [
        {
          id: "c1",
          message: "GUIA",
          created_time: now,
          from: { id: "person_9", name: "Ana" },
          comments: { data: [{ id: "r1", from: { id: "page_1", name: "Page" } }] },
        },
      ],
    });
    const comments = await getRecentMediaComments(PAGE, "page_1_post_1", 0);
    expect(calledUrl().searchParams.get("fields")).toBe(
      "id,message,created_time,from,comments{from}"
    );
    expect(comments).toEqual([
      {
        id: "c1",
        text: "GUIA",
        timestamp: now,
        from: { id: "person_9", username: "Ana" },
        replies: { data: [{ id: "r1", from: { id: "page_1", username: "Page" } }] },
      },
    ]);
  });

  it("lists Page posts as media", async () => {
    respond({
      data: [
        {
          id: "page_1_post_1",
          message: "Comenta GUIA",
          created_time: "2026-12-09T10:00:00+0000",
          permalink_url: "https://facebook.com/p/1",
          full_picture: "https://img/1.jpg",
          status_type: "added_video",
          comments: { summary: { total_count: 4 } },
          reactions: { summary: { total_count: 7 } },
        },
      ],
    });
    const media = await getUserMedia(PAGE, 10, "page_1");
    expect(calledUrl().pathname).toBe("/v25.0/page_1/posts");
    expect(media).toEqual([
      {
        id: "page_1_post_1",
        caption: "Comenta GUIA",
        media_type: "VIDEO",
        thumbnail_url: "https://img/1.jpg",
        timestamp: "2026-12-09T10:00:00+0000",
        permalink: "https://facebook.com/p/1",
        like_count: 7,
        comments_count: 4,
      },
    ]);
  });

  it("reads the Page profile", async () => {
    respond({ id: "page_1", name: "Mi Página", followers_count: 12 });
    const info = await getUserInfo(PAGE, "page_1");
    expect(info).toMatchObject({
      id: "page_1",
      user_id: "page_1",
      username: "Mi Página",
      followers_count: 12,
    });
  });

  it("subscribes the Page to feed and Messenger fields", async () => {
    respond({ success: true });
    await subscribeInstagramAccountToWebhooks("page_1", PAGE);
    const url = calledUrl();
    expect(url.pathname).toBe("/v25.0/page_1/subscribed_apps");
    expect(url.searchParams.get("subscribed_fields")).toBe(
      "feed,messages,messaging_postbacks,message_reads"
    );
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
  });

  it("never asks Meta for follow status or post insights on a Page", async () => {
    expect(await getUserFollowStatus(PAGE, "psid_1")).toBeNull();
    await expect(getMediaInsights(PAGE, "p", ["reach"])).rejects.toBeInstanceOf(
      PermissionError
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists the system user's Pages with their tokens", async () => {
    respond({
      data: [
        { id: "page_1", name: "Mi Página", access_token: "pt" },
        { id: "page_2", name: "Sin token" },
      ],
    });
    expect(await getSystemUserPages("system_token")).toEqual([
      { id: "page_1", name: "Mi Página", accessToken: "pt" },
    ]);
  });

  it("keeps Instagram calls unchanged", async () => {
    respond({ id: "reply_1" });
    await sendCommentReply("ig_token", "c1", "hola");
    expect(calledUrl().href).toBe("https://graph.instagram.com/v25.0/c1/replies");
  });
});
