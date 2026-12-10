import { NextResponse } from "next/server";
import { getBaseUrl } from "@/lib/env";
import { createOAuthState } from "@/lib/meta/oauth";
import { getYouTubeAuthorizationUrl } from "@/lib/youtube/client";
import {
  canManageWorkspace,
  getCurrentWorkspaceContext,
} from "@/lib/workspace-access";

/** Send the owner to Google to let OpenReply manage the channel's comments. */
export async function GET() {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    return NextResponse.redirect(`${getBaseUrl()}/login`);
  }
  if (!canManageWorkspace(context.role)) {
    return NextResponse.redirect(`${getBaseUrl()}/settings?youtube=forbidden`);
  }

  const missing = ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET"].filter(
    (name) => !process.env[name]
  );
  if (missing.length > 0) {
    return NextResponse.redirect(
      `${getBaseUrl()}/settings?youtube=misconfigured&missing=${encodeURIComponent(
        missing.join(",")
      )}`
    );
  }

  const redirectUri = `${getBaseUrl()}/api/youtube/callback`;
  const state = createOAuthState(context.workspaceId);
  return NextResponse.redirect(getYouTubeAuthorizationUrl(redirectUri, state));
}
