import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { canConnectInstagramAccount } from "@/lib/instagram-accounts";
import {
  getSystemUserPages,
  subscribeInstagramAccountToWebhooks,
} from "@/lib/meta/client";
import { encryptToken } from "@/lib/meta/oauth";
import {
  canManageWorkspace,
  getCurrentWorkspaceContext,
} from "@/lib/workspace-access";

/**
 * Connect the Facebook Pages that FACEBOOK_SYSTEM_USER_TOKEN can act for.
 *
 * There is no login dialog: the token belongs to a system user of the
 * business that owns the Pages, created in Business Settings with the Page
 * assigned to it. Each Page becomes a META account with metaLogin
 * FACEBOOK_PAGE, its Page ID in instagramId and its own Page access token,
 * stored encrypted like every other token. Campaigns, the queue and the logs
 * then treat it like an Instagram account.
 *
 * POST, not GET: it writes, and a GET could be triggered by a link on another
 * site with the session cookie attached.
 */
export async function POST() {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }
  if (!canManageWorkspace(context.role)) {
    return NextResponse.json(
      { success: false, error: "Only owners and admins can connect accounts" },
      { status: 403 }
    );
  }

  const systemUserToken = process.env.FACEBOOK_SYSTEM_USER_TOKEN;
  if (!systemUserToken) {
    return NextResponse.json(
      {
        success: false,
        error: "FACEBOOK_SYSTEM_USER_TOKEN is not set on the server.",
      },
      { status: 400 }
    );
  }

  try {
    const pages = await getSystemUserPages(systemUserToken);
    if (pages.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error:
            "The system user token sees no Page. Assign the Page to the system user in Business Settings and generate the token again.",
        },
        { status: 400 }
      );
    }

    const connected: string[] = [];
    const skipped: string[] = [];

    for (const page of pages) {
      const allowed = await canConnectInstagramAccount({
        workspaceId: context.workspaceId,
        instagramId: page.id,
      });
      if (!allowed.allowed) {
        skipped.push(page.name);
        continue;
      }

      const auth = { accessToken: page.accessToken, facebookPage: true };
      let webhookSubscribed = false;
      try {
        const subscription = await subscribeInstagramAccountToWebhooks(
          page.id,
          auth
        );
        webhookSubscribed = Boolean(subscription.success);
      } catch (subscriptionError) {
        console.warn(
          "[Facebook Connect] Webhook subscription failed:",
          subscriptionError instanceof Error
            ? subscriptionError.message
            : subscriptionError
        );
      }

      const data = {
        username: page.name,
        name: page.name,
        accessToken: encryptToken(page.accessToken),
        // A Page token derived from a never-expiring system user token does
        // not expire.
        tokenExpiresAt: null,
        webhookSubscribed,
        metaLogin: "FACEBOOK_PAGE",
      } as const;

      const existing = await prisma.instagramAccount.findUnique({
        where: { instagramId: page.id },
      });
      if (existing) {
        const updated = await prisma.instagramAccount.updateMany({
          where: {
            id: existing.id,
            workspaceId: context.workspaceId,
            provider: "META",
          },
          data,
        });
        if (!updated.count) {
          skipped.push(page.name);
          continue;
        }
      } else {
        await prisma.instagramAccount.create({
          data: {
            ...data,
            workspaceId: context.workspaceId,
            instagramId: page.id,
            provider: "META",
          },
        });
      }
      connected.push(page.name);
    }

    return NextResponse.json({ success: true, data: { connected, skipped } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[Facebook Connect] Error:", message);
    await prisma.operationalEvent
      .create({
        data: {
          source: "SYSTEM",
          level: "ERROR",
          workspaceId: context.workspaceId,
          message: "Facebook Page connection failed",
          payload: { reason: message },
        },
      })
      .catch(() => {});
    return NextResponse.json(
      { success: false, error: message.slice(0, 300) },
      { status: 500 }
    );
  }
}
