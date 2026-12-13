import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  attachPendingNextReels: vi.fn(),
  reconcileComments: vi.fn(),
  recordWorkerHeartbeat: vi.fn(),
  createDMWorker: vi.fn(),
}));

vi.mock("@/lib/automation/attach-next-reel", () => ({
  attachPendingNextReels: mocks.attachPendingNextReels,
}));
vi.mock("@/lib/polling/comment-reconciler", () => ({
  reconcileComments: mocks.reconcileComments,
}));
vi.mock("@/lib/ops/worker-health", () => ({
  recordWorkerHeartbeat: mocks.recordWorkerHeartbeat,
}));
vi.mock("@/lib/queue/dm-worker", () => ({
  createDMWorker: mocks.createDMWorker,
}));

import { runWorkerPass } from "@/lib/queue/serverless-run";

// A stand-in for a BullMQ worker: run() keeps going until close().
function fakeWorker(script: (w: EventEmitter) => void) {
  const emitter = new EventEmitter() as EventEmitter & {
    run: () => Promise<void>;
    close: ReturnType<typeof vi.fn>;
  };
  let stop: () => void = () => {};
  emitter.run = () => {
    setTimeout(() => script(emitter), 0);
    return new Promise<void>((resolve) => {
      stop = resolve;
    });
  };
  emitter.close = vi.fn(async () => stop());
  return emitter;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.attachPendingNextReels.mockResolvedValue({ bound: 1, failedAccounts: 0 });
  mocks.reconcileComments.mockResolvedValue(undefined);
  mocks.recordWorkerHeartbeat.mockResolvedValue(undefined);
});

describe("runWorkerPass", () => {
  it("sweeps, drains the queue, then closes the worker", async () => {
    const worker = fakeWorker((w) => {
      w.emit("completed");
      w.emit("completed");
      w.emit("failed");
      w.emit("drained");
    });
    mocks.createDMWorker.mockReturnValue(worker);

    const result = await runWorkerPass({
      budgetMs: 5_000,
      heartbeatTtlSeconds: 420,
    });

    expect(mocks.createDMWorker).toHaveBeenCalledWith({ autorun: false });
    expect(mocks.reconcileComments).toHaveBeenCalledOnce();
    expect(worker.close).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      attached: 1,
      reconcileError: null,
      completed: 2,
      failed: 1,
      stoppedBy: "drained",
    });
    expect(mocks.recordWorkerHeartbeat).toHaveBeenCalledWith(
      expect.objectContaining({ ttlSeconds: 420 })
    );
  });

  it("stops at the time budget when the queue never drains", async () => {
    const worker = fakeWorker(() => {});
    mocks.createDMWorker.mockReturnValue(worker);

    const result = await runWorkerPass({
      budgetMs: 20,
      minQueueMs: 20,
      heartbeatTtlSeconds: 420,
    });

    expect(result.stoppedBy).toBe("budget");
    expect(worker.close).toHaveBeenCalledOnce();
  });

  it("still processes the queue when reconciliation fails", async () => {
    mocks.reconcileComments.mockRejectedValue(new Error("Meta down"));
    const worker = fakeWorker((w) => w.emit("drained"));
    mocks.createDMWorker.mockReturnValue(worker);

    const result = await runWorkerPass({
      budgetMs: 5_000,
      heartbeatTtlSeconds: 420,
    });

    expect(result.reconcileError).toBe("Meta down");
    expect(result.stoppedBy).toBe("drained");
  });
});

describe("GET /api/cron/run-worker", () => {
  it("rejects calls without the cron secret", async () => {
    vi.stubEnv("CRON_SECRET", "test-secret");
    const { GET } = await import("@/app/api/cron/run-worker/route");
    const { NextRequest } = await import("next/server");

    const noAuth = await GET(new NextRequest("http://x/api/cron/run-worker"));
    const wrong = await GET(
      new NextRequest("http://x/api/cron/run-worker", {
        headers: { authorization: "Bearer nope" },
      })
    );

    expect(noAuth.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(mocks.createDMWorker).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("runs a pass with the right secret", async () => {
    vi.stubEnv("CRON_SECRET", "test-secret");
    mocks.createDMWorker.mockReturnValue(fakeWorker((w) => w.emit("drained")));
    const { GET } = await import("@/app/api/cron/run-worker/route");
    const { NextRequest } = await import("next/server");

    const response = await GET(
      new NextRequest("http://x/api/cron/run-worker", {
        headers: { authorization: "Bearer test-secret" },
      })
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.stoppedBy).toBe("drained");
    vi.unstubAllEnvs();
  });
});
