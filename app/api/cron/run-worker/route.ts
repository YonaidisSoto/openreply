import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { runWorkerPass } from "@/lib/queue/serverless-run";

/**
 * Runs the DM worker for one bounded pass, for deployments without an
 * always-on worker process. Call it every 5 minutes from an external scheduler
 * (Vercel's free crons only run once a day) with
 * `Authorization: Bearer <CRON_SECRET>`. See docs in MEJORAS.md.
 */

export const maxDuration = 60;
export const dynamic = "force-dynamic";

// Leaves headroom under maxDuration for jobs that are mid-send at the cutoff.
const PASS_BUDGET_MS = 40_000;
// One scheduler interval (5 min) plus slack before /api/health flags the worker.
const HEARTBEAT_TTL_SECONDS = 7 * 60;

function authorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET || process.env.NEXTAUTH_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function handle(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const result = await runWorkerPass({
    budgetMs: PASS_BUDGET_MS,
    heartbeatTtlSeconds: HEARTBEAT_TTL_SECONDS,
  });

  return NextResponse.json(
    { success: true, data: result },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export const GET = handle;
export const POST = handle;
