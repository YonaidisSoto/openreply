/**
 * YouTube Data API v3, shaped like the Instagram client.
 *
 * A YouTube channel is stored as a META account with metaLogin YOUTUBE: the
 * channel ID goes in instagramId and the OAuth refresh token, encrypted, in
 * accessToken. The functions in lib/meta/client.ts branch here when the
 * context carries `youtube`, and map YouTube objects onto InstagramComment,
 * InstagramMedia and InstagramUser so the reconciler, the worker and the
 * dashboard need no YouTube-specific code.
 *
 * YouTube has no webhooks and no private messages. Comments are found by the
 * reconciler's polling, and the only reply is a public one in the comment.
 *
 * Quota (10,000 units a day by default): list calls cost 1 unit, a reply
 * (comments.insert) costs 50.
 */
import { requireEnv } from "@/lib/env";
import {
  MetaApiError,
  PermissionError,
  RateLimitError,
  TokenExpiredError,
  type InstagramComment,
  type InstagramMedia,
  type InstagramUser,
} from "@/lib/meta/client";

const API = "https://www.googleapis.com/youtube/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

// Read the channel, list its videos and comments, and post replies.
export const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

export function getYouTubeAuthorizationUrl(redirectUri: string, state: string) {
  const url = new URL(AUTH_URL);
  url.searchParams.set("client_id", requireEnv("YOUTUBE_CLIENT_ID"));
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", YOUTUBE_SCOPE);
  // offline + consent: Google only returns a refresh token on the first
  // consent, so ask for it every time the channel is connected.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return url.toString();
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  error?: string;
  error_description?: string;
}

/** Exchange the OAuth code for a refresh token (and a first access token). */
export async function exchangeYouTubeCode(
  code: string,
  redirectUri: string
): Promise<{ refreshToken: string; accessToken: string }> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: requireEnv("YOUTUBE_CLIENT_ID"),
      client_secret: requireEnv("YOUTUBE_CLIENT_SECRET"),
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  const data = (await response.json()) as GoogleTokenResponse;
  if (!response.ok || !data.access_token) {
    throw new Error(
      `Google token exchange failed: ${data.error_description ?? data.error ?? response.status}`
    );
  }
  if (!data.refresh_token) {
    throw new Error(
      "Google returned no refresh token. Remove the app's access at myaccount.google.com/permissions and connect again."
    );
  }
  return { refreshToken: data.refresh_token, accessToken: data.access_token };
}

// Access tokens last an hour. Keep one per refresh token in memory so a sweep
// does not ask Google for a new one on every call.
const accessTokenCache = new Map<string, { token: string; expiresAt: number }>();

async function getAccessToken(refreshToken: string): Promise<string> {
  const cached = accessTokenCache.get(refreshToken);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: requireEnv("YOUTUBE_CLIENT_ID"),
      client_secret: requireEnv("YOUTUBE_CLIENT_SECRET"),
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const data = (await response.json()) as GoogleTokenResponse;
  if (!response.ok || !data.access_token) {
    accessTokenCache.delete(refreshToken);
    // invalid_grant: the access was revoked or the refresh token expired.
    // Reconnecting the channel is the fix, which is what a token error says.
    throw new TokenExpiredError(
      `YouTube access is no longer valid (${data.error ?? response.status}). Connect the channel again.`
    );
  }
  accessTokenCache.set(refreshToken, {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  });
  return data.access_token;
}

interface GoogleApiError {
  error?: {
    code?: number;
    message?: string;
    errors?: { reason?: string }[];
  };
}

// Map Google errors onto the Meta error classes the worker already
// understands: auth → token error, quota → rate limit, anything refused → a
// permission error (a confirmed rejection, not worth retrying).
async function call<T>(
  refreshToken: string,
  path: string,
  init: { method?: string; params?: Record<string, string>; body?: unknown } = {}
): Promise<T> {
  const accessToken = await getAccessToken(refreshToken);
  const url = new URL(`${API}/${path}`);
  for (const [key, value] of Object.entries(init.params ?? {}))
    url.searchParams.set(key, value);
  const response = await fetch(url.toString(), {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  const data = (await response.json().catch(() => ({}))) as T & GoogleApiError;
  if (!response.ok || data.error) {
    const status = data.error?.code ?? response.status;
    const reason = data.error?.errors?.[0]?.reason ?? "-";
    const message = `${data.error?.message ?? "Unknown YouTube API error"} (/${path}) [code=${status} reason=${reason}]`;
    if (status === 401) {
      accessTokenCache.delete(refreshToken);
      throw new TokenExpiredError(message);
    }
    if (
      status === 429 ||
      reason === "quotaExceeded" ||
      reason === "rateLimitExceeded" ||
      reason === "userRateLimitExceeded"
    ) {
      throw new RateLimitError(message);
    }
    // Default codes on purpose: the worker reads them (isConfirmedSendRejection)
    // to know that nothing was posted. The HTTP status stays in the message.
    if (status === 400 || status === 403 || status === 404) {
      throw new PermissionError(message);
    }
    throw new MetaApiError(status, undefined, undefined, message);
  }
  return data;
}

// --- Channel ---------------------------------------------------------------

interface Channel {
  id: string;
  snippet?: {
    title?: string;
    customUrl?: string;
    thumbnails?: { default?: { url?: string } };
  };
  statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean };
}

function fromChannel(c: Channel): InstagramUser {
  const subscribers = Number(c.statistics?.subscriberCount);
  return {
    id: c.id,
    user_id: c.id,
    username: (c.snippet?.customUrl ?? c.snippet?.title ?? c.id).replace(/^@/, ""),
    name: c.snippet?.title,
    profile_picture_url: c.snippet?.thumbnails?.default?.url,
    ...(!c.statistics?.hiddenSubscriberCount && Number.isFinite(subscribers)
      ? { followers_count: subscribers }
      : {}),
  };
}

/** The channel the refresh token belongs to (used when connecting). */
export async function getMyChannel(refreshToken: string): Promise<InstagramUser> {
  const data = await call<{ items?: Channel[] }>(refreshToken, "channels", {
    params: { part: "snippet,statistics", mine: "true" },
  });
  const channel = data.items?.[0];
  if (!channel) throw new Error("This Google account has no YouTube channel.");
  return fromChannel(channel);
}

export async function getChannelInfo(
  refreshToken: string,
  channelId?: string
): Promise<InstagramUser> {
  if (!channelId) return getMyChannel(refreshToken);
  const data = await call<{ items?: Channel[] }>(refreshToken, "channels", {
    params: { part: "snippet,statistics", id: channelId },
  });
  const channel = data.items?.[0];
  if (!channel) throw new Error("YouTube channel not found.");
  return fromChannel(channel);
}

// --- Videos ----------------------------------------------------------------

interface PlaylistItem {
  snippet?: {
    title?: string;
    publishedAt?: string;
    thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
  };
  contentDetails?: { videoId?: string; videoPublishedAt?: string };
}

interface VideoStats {
  id: string;
  statistics?: { likeCount?: string; commentCount?: string; viewCount?: string };
}

// Every channel's uploads live in a playlist whose ID is the channel ID with
// "UC" swapped for "UU". Reading it costs 1 unit; search.list would cost 100.
function uploadsPlaylistId(channelId: string): string {
  return channelId.startsWith("UC") ? `UU${channelId.slice(2)}` : channelId;
}

/** The channel's latest videos, newest first, shaped like Instagram media. */
export async function getChannelVideos(
  refreshToken: string,
  channelId: string | undefined,
  max: number
): Promise<InstagramMedia[]> {
  if (!channelId) throw new Error("A YouTube call needs the channel ID");
  const items: PlaylistItem[] = [];
  let pageToken: string | undefined;
  do {
    const page = await call<{ items?: PlaylistItem[]; nextPageToken?: string }>(
      refreshToken,
      "playlistItems",
      {
        params: {
          part: "snippet,contentDetails",
          playlistId: uploadsPlaylistId(channelId),
          maxResults: String(Math.min(50, max - items.length)),
          ...(pageToken ? { pageToken } : {}),
        },
      }
    );
    items.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken && items.length < max);

  const ids = items
    .map((i) => i.contentDetails?.videoId)
    .filter((id): id is string => Boolean(id));

  // Like and comment counts, 50 videos per call.
  const stats = new Map<string, VideoStats["statistics"]>();
  for (let i = 0; i < ids.length; i += 50) {
    const data = await call<{ items?: VideoStats[] }>(refreshToken, "videos", {
      params: { part: "statistics", id: ids.slice(i, i + 50).join(",") },
    });
    for (const v of data.items ?? []) stats.set(v.id, v.statistics);
  }

  return items
    .filter((i) => i.contentDetails?.videoId)
    .slice(0, max)
    .map((i) => {
      const id = i.contentDetails!.videoId!;
      const s = stats.get(id);
      const likes = Number(s?.likeCount);
      const comments = Number(s?.commentCount);
      return {
        id,
        caption: i.snippet?.title,
        media_type: "VIDEO",
        thumbnail_url:
          i.snippet?.thumbnails?.medium?.url ?? i.snippet?.thumbnails?.default?.url,
        timestamp: i.contentDetails?.videoPublishedAt ?? i.snippet?.publishedAt ?? "",
        permalink: `https://www.youtube.com/watch?v=${id}`,
        ...(Number.isFinite(likes) ? { like_count: likes } : {}),
        ...(Number.isFinite(comments) ? { comments_count: comments } : {}),
      };
    });
}

// --- Comments --------------------------------------------------------------

interface CommentSnippet {
  textOriginal?: string;
  textDisplay?: string;
  authorDisplayName?: string;
  authorChannelId?: { value?: string };
  publishedAt?: string;
}

interface CommentThread {
  id: string;
  snippet?: { topLevelComment?: { id: string; snippet?: CommentSnippet } };
  replies?: { comments?: { id: string; snippet?: CommentSnippet }[] };
}

// The thread ID is the top-level comment's ID, which is what a reply's
// parentId takes. Replies come along (the first few), so the reconciler can
// see whether the channel already answered.
function fromThread(t: CommentThread): InstagramComment {
  const top = t.snippet?.topLevelComment?.snippet;
  const authorId = top?.authorChannelId?.value;
  return {
    id: t.snippet?.topLevelComment?.id ?? t.id,
    text: top?.textOriginal ?? top?.textDisplay ?? "",
    timestamp: top?.publishedAt ?? "",
    ...(authorId
      ? { from: { id: authorId, username: top?.authorDisplayName?.replace(/^@/, "") } }
      : {}),
    replies: {
      data: (t.replies?.comments ?? []).map((r) => {
        const replyAuthor = r.snippet?.authorChannelId?.value;
        return { id: r.id, ...(replyAuthor ? { from: { id: replyAuthor } } : {}) };
      }),
    },
  };
}

/** Recent top-level comments on a video, newest first, back to `sinceMs`. */
export async function getRecentVideoComments(
  refreshToken: string,
  videoId: string,
  sinceMs: number,
  max = 800
): Promise<InstagramComment[]> {
  const results: InstagramComment[] = [];
  let pageToken: string | undefined;
  do {
    const page = await call<{ items?: CommentThread[]; nextPageToken?: string }>(
      refreshToken,
      "commentThreads",
      {
        params: {
          part: "snippet,replies",
          videoId,
          order: "time",
          textFormat: "plainText",
          maxResults: "100",
          ...(pageToken ? { pageToken } : {}),
        },
      }
    );
    const data = (page.items ?? []).map(fromThread);
    results.push(...data);
    const oldest = data[data.length - 1];
    if (oldest?.timestamp && Date.parse(oldest.timestamp) < sinceMs) break;
    pageToken = page.nextPageToken;
  } while (pageToken && results.length < max);

  return results
    .filter((c) => !c.timestamp || Date.parse(c.timestamp) >= sinceMs)
    .slice(0, max);
}

/** Reply in the comment's thread, as the channel. */
export async function replyToComment(
  refreshToken: string,
  commentId: string,
  message: string
): Promise<{ id: string }> {
  return call<{ id: string }>(refreshToken, "comments", {
    method: "POST",
    params: { part: "snippet" },
    body: { snippet: { parentId: commentId, textOriginal: message } },
  });
}
