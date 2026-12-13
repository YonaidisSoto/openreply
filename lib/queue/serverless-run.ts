/**
 * One bounded worker pass, for hosts without an always-on process.
 *
 * An external scheduler (for example cron-job.org every 5 minutes) calls
 * /api/cron/run-worker, which runs this: it does the worker's polling sweep
 * (next-reel attachment + comment reconciliation), then drains the BullMQ queue
 * until it is empty or the time budget runs out, then records a heartbeat that
 * stays healthy until the next scheduled run. Delayed jobs (follow-ups, follow
 * re-checks, pacing holds, retry backoff) are picked up by the first pass after
 * they become due.
 */

import os from "node:os";
import { attachPendingNextReels } from "@/lib/automation/attach-next-reel";
import { recordWorkerHeartbeat } from "@/lib/ops/worker-health";
import { reconcileComments } from "@/lib/polling/comment-reconciler";
import { createDMWorker } from "@/lib/queue/dm-worker";

export interface WorkerPassResult {
  attached: number;
  reconcileError: string | null;
  completed: number;
  failed: number;
  stoppedBy: "drained" | "budget";
  durationMs: number;
}

export interface WorkerPassOptions {
  // Total time this pass may take, polling sweep included.
  budgetMs: number;
  // Time reserved for the queue even when the sweep is slow.
  minQueueMs?: number;
  // How long the heartbeat counts as healthy: the scheduler interval plus slack.
  heartbeatTtlSeconds: number;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : "Unknown error";
}

export async function runWorkerPass(
  options: WorkerPassOptions
): Promise<WorkerPassResult> {
  const startedAt = Date.now();
  const minQueueMs = options.minQueueMs ?? 5_000;

  const heartbeat = () =>
    recordWorkerHeartbeat({
      pid: process.pid,
      hostname: os.hostname(),
      startedAt: new Date(startedAt).toISOString(),
      ttlSeconds: options.heartbeatTtlSeconds,
    }).catch((error) => {
      console.error("[Worker pass] Heartbeat failed:", message(error));
    });

  await heartbeat();

  // Sweep first, so comments it finds are sent in this same pass.
  let attached = 0;
  let reconcileError: string | null = null;
  try {
    attached = (await attachPendingNextReels()).bound;
    await reconcileComments();
  } catch (error) {
    reconcileError = message(error);
    console.error("[Worker pass] Comment reconciliation failed:", reconcileError);
  }

  const queueBudgetMs = Math.max(
    minQueueMs,
    options.budgetMs - (Date.now() - startedAt)
  );

  const worker = createDMWorker({ autorun: false });
  let completed = 0;
  let failed = 0;
  worker.on("completed", () => completed++);
  worker.on("failed", () => failed++);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const drained = new Promise<"drained">((resolve) =>
    worker.once("drained", () => resolve("drained"))
  );
  const outOfTime = new Promise<"budget">((resolve) => {
    timer = setTimeout(() => resolve("budget"), queueBudgetMs);
  });

  const running = worker.run().catch((error) => {
    console.error("[Worker pass] Worker stopped:", message(error));
  });
  const stoppedBy = await Promise.race([drained, outOfTime]);
  clearTimeout(timer);

  // close() lets jobs already running finish; nothing new is taken.
  await worker.close();
  await running;
  await heartbeat();

  return {
    attached,
    reconcileError,
    completed,
    failed,
    stoppedBy,
    durationMs: Date.now() - startedAt,
  };
}
