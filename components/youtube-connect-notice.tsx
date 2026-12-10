"use client";

import { useI18n } from "@/lib/i18n/provider";
import { useSearchParams } from "next/navigation";

/** Surfaces the ?youtube= code /api/youtube/callback redirects back with. */
export function YouTubeConnectNotice() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const status = searchParams.get("youtube");
  if (!status) return null;

  const ok = status === "connected";
  const title = ok
    ? t("YouTube channel connected")
    : status === "denied"
      ? t("YouTube connection cancelled")
      : t("YouTube connection failed");
  const detail =
    status === "misconfigured"
      ? t("YouTube is not configured on the server: set YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET.")
      : status === "already_connected"
        ? t("That channel is connected to another workspace.")
        : status === "failed"
          ? searchParams.get("reason")
          : null;

  return (
    <div
      role="status"
      className={`rounded border p-4 text-sm ${
        ok
          ? "border-success/20 bg-success/10 text-success"
          : "border-error/20 bg-error/10 text-error"
      }`}
    >
      <p className="font-semibold">{title}</p>
      {detail && <p className="mt-1 break-words text-xs opacity-80">{detail}</p>}
    </div>
  );
}
