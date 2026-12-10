import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { getBaseUrl } from "@/lib/env";
import { canConnectInstagramAccount } from "@/lib/instagram-accounts";
import { encryptToken, verifyOAuthState } from "@/lib/meta/oauth";
import { exchangeYouTubeCode, getMyChannel } from "@/lib/youtube/client";
import { canManageWorkspace } from "@/lib/workspace-access";

/**
 * Google's answer after the owner allowed access. The channel becomes a META
 * account with metaLogin YOUTUBE: channel ID in instagramId and the Google
 * refresh token, encrypted, in accessToken. With the consent screen in
 * production the refresh token does not expire, so tokenExpiresAt stays null
 * and the refresh cron leaves the row alone.
 */
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const error = request.nextUrl.searchParams.get("error");
  const state = verifyOAuthState(request.nextUrl.searchParams.get("state"));
  const baseUrl = getBaseUrl();

  if (error) {
    return NextResponse.redirect(`${baseUrl}/settings?youtube=denied`);
  }
  if (!code || !state) {
    return NextResponse.redirect(`${baseUrl}/settings?youtube=invalid`);
  }

  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.redirect(`${baseUrl}/login`);
  }
  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId: state.workspaceId, userId: session.user.id },
  });
  if (!membership || !canManageWorkspace(membership.role)) {
    return NextResponse.redirect(`${baseUrl}/settings?youtube=forbidden`);
  }

  try {
    const { refreshToken } = await exchangeYouTubeCode(
      code,
      `${baseUrl}/api/youtube/callback`
    );
    const channel = await getMyChannel(refreshToken);

    const allowed = await canConnectInstagramAccount({
      workspaceId: state.workspaceId,
      instagramId: channel.id,
    });
    if (!allowed.allowed) {
      return NextResponse.redirect(`${baseUrl}/settings?youtube=already_connected`);
    }

    const data = {
      username: channel.username,
      name: channel.name,
      accessToken: encryptToken(refreshToken),
      tokenExpiresAt: null,
      webhookSubscribed: false,
      metaLogin: "YOUTUBE",
    } as const;

    const existing = await prisma.instagramAccount.findUnique({
      where: { instagramId: channel.id },
    });
    if (existing) {
      const updated = await prisma.instagramAccount.updateMany({
        where: { id: existing.id, workspaceId: state.workspaceId, provider: "META" },
        data,
      });
      if (!updated.count) {
        return NextResponse.redirect(`${baseUrl}/settings?youtube=already_connected`);
      }
    } else {
      await prisma.instagramAccount.create({
        data: {
          ...data,
          workspaceId: state.workspaceId,
          instagramId: channel.id,
          provider: "META",
        },
      });
    }

    return NextResponse.redirect(`${baseUrl}/settings?youtube=connected`);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[YouTube Callback] Error:", message);
    await prisma.operationalEvent
      .create({
        data: {
          source: "SYSTEM",
          level: "ERROR",
          workspaceId: state.workspaceId,
          message: "YouTube connection failed",
          payload: { reason: message },
        },
      })
      .catch(() => {});
    return NextResponse.redirect(
      `${baseUrl}/settings?youtube=failed&reason=${encodeURIComponent(
        message.slice(0, 200)
      )}`
    );
  }
}
