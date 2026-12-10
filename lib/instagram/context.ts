import { decryptToken } from "@/lib/meta/oauth";
import { prisma } from "@/lib/db/client";

export type InstagramContext =
  | {
      provider: "META";
      accessToken: string;
      instagramId: string;
      // The token came from Unified login, so calls go to graph.facebook.com.
      unifiedLogin: boolean;
      // A Facebook Page (Page access token, Page ID in instagramId). Also on
      // graph.facebook.com, but comments, posts and profile use Page endpoints.
      facebookPage?: boolean;
      // A YouTube channel: accessToken is the Google refresh token, calls go
      // through lib/youtube/client.ts.
      youtube?: boolean;
    }
  | {
      provider: "ZERNIO";
      apiKey: string;
      accountId: string;
      instagramId: string;
      operationId?: string;
    };

export type ProviderAccount = {
  provider: "META" | "ZERNIO";
  metaLogin: "INSTAGRAM" | "UNIFIED" | "FACEBOOK_PAGE" | "YOUTUBE";
  workspaceId: string;
  zernioAccountId: string | null;
  instagramId: string;
  accessToken: string;
};

export function hasInstagramCredentials(
  account: Pick<ProviderAccount, "provider" | "accessToken" | "zernioAccountId">
) {
  return account.provider === "ZERNIO"
    ? Boolean(account.zernioAccountId)
    : Boolean(account.accessToken);
}

export async function createInstagramContext(
  account: ProviderAccount,
  operationId?: string
): Promise<InstagramContext> {
  if (account.provider !== "ZERNIO")
    return {
      provider: "META",
      accessToken: decryptToken(account.accessToken),
      instagramId: account.instagramId,
      unifiedLogin:
        account.metaLogin === "UNIFIED" ||
        account.metaLogin === "FACEBOOK_PAGE",
      ...(account.metaLogin === "FACEBOOK_PAGE" ? { facebookPage: true } : {}),
      ...(account.metaLogin === "YOUTUBE" ? { youtube: true } : {}),
    };
  if (!account.zernioAccountId)
    throw new Error("Zernio account is not connected");
  const connection = await prisma.zernioConnection.findUnique({
    where: { workspaceId: account.workspaceId },
    select: { apiKey: true },
  });
  if (!connection) throw new Error("Zernio workspace connection is missing");
  return {
    provider: "ZERNIO",
    apiKey: decryptToken(connection.apiKey),
    accountId: account.zernioAccountId,
    instagramId: account.instagramId,
    ...(operationId ? { operationId } : {}),
  };
}

export type ZernioContext = Extract<InstagramContext, { provider: "ZERNIO" }>;
