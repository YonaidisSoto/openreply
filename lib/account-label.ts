// No server imports: client components use this too.

/** How an account is named in the UI: @handle, or the Page / channel name. */
export function accountDisplayName(account: {
  username: string;
  metaLogin?: string | null;
}): string {
  if (account.metaLogin === "FACEBOOK_PAGE")
    return `Facebook · ${account.username}`;
  if (account.metaLogin === "YOUTUBE") return `YouTube · ${account.username}`;
  return `@${account.username}`;
}

export function isFacebookPageAccount(
  account: { metaLogin?: string | null } | null | undefined
): boolean {
  return account?.metaLogin === "FACEBOOK_PAGE";
}

export function isYouTubeAccount(
  account: { metaLogin?: string | null } | null | undefined
): boolean {
  return account?.metaLogin === "YOUTUBE";
}
