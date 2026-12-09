// No server imports: client components use this too.

/** How an account is named in the UI: @handle, or the Facebook Page name. */
export function accountDisplayName(account: {
  username: string;
  metaLogin?: string | null;
}): string {
  return account.metaLogin === "FACEBOOK_PAGE"
    ? `Facebook · ${account.username}`
    : `@${account.username}`;
}

export function isFacebookPageAccount(
  account: { metaLogin?: string | null } | null | undefined
): boolean {
  return account?.metaLogin === "FACEBOOK_PAGE";
}
