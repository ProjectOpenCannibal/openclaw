import { beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorCodes } from "../protocol/index.js";
import type { GatewayRequestContext, GatewayRequestHandlerOptions } from "./types.js";

const mocks = vi.hoisted(() => ({
  spawnNativeWorker: vi.fn(),
  getNativeWorker: vi.fn(),
  getNativeWorkerResult: vi.fn(),
  cancelNativeWorker: vi.fn(),
  steerNativeWorker: vi.fn(),
  callGateway: vi.fn(),
}));

vi.mock("../../agents/native-workers.js", () => ({
  spawnNativeWorker: mocks.spawnNativeWorker,
  getNativeWorker: mocks.getNativeWorker,
  getNativeWorkerResult: mocks.getNativeWorkerResult,
  cancelNativeWorker: mocks.cancelNativeWorker,
  steerNativeWorker: mocks.steerNativeWorker,
}));

vi.mock("../call.js", () => ({
  callGateway: mocks.callGateway,
}));

import { workersHandlers } from "./workers.js";

function makeContext(): GatewayRequestContext {
  return {
    logGateway: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    dedupe: new Map(),
    addChatRun: vi.fn(),
  } as unknown as GatewayRequestContext;
}

async function invoke(
  method: keyof typeof workersHandlers,
  params: Record<string, unknown>,
  respond = vi.fn(),
) {
  const handler = workersHandlers[method];
  await handler({
    params,
    respond: respond as GatewayRequestHandlerOptions["respond"],
    context: makeContext(),
    req: { type: "req", id: `${method}-req`, method },
    client: null,
    isWebchatConnect: () => false,
  });
  return respond;
}

describe("workersHandlers", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("validates workers.spawn required params and forwards parsed options", async () => {
    let respond = await invoke("workers.spawn", { task: "x" });
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ code: ErrorCodes.INVALID_REQUEST, message: "requesterSessionKey required" }),
    );

    respond = await invoke("workers.spawn", { requesterSessionKey: "agent:main:main" });
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ code: ErrorCodes.INVALID_REQUEST, message: "task required" }),
    );

    mocks.spawnNativeWorker.mockResolvedValue({
      status: "accepted",
      workerId: "worker-1",
      runId: "run-1",
      childSessionKey: "agent:main:subagent:worker-1",
    });

    respond = await invoke("workers.spawn", {
      requesterSessionKey: "agent:main:main",
      task: "  do work  ",
      agentId: "main",
      label: "  sample  ",
      model: "gpt",
      thinking: "high",
      runTimeoutSeconds: 30,
      thread: true,
      mode: "session",
      cleanup: "delete",
      expectsCompletionMessage: false,
      channel: "discord",
      accountId: "acct",
      to: "target",
      threadId: "thread-1",
      groupId: "group-1",
      groupChannel: "chan-1",
      groupSpace: "space-1",
    });

    expect(mocks.spawnNativeWorker).toHaveBeenCalledWith({
      requesterSessionKey: "agent:main:main",
      task: "do work",
      agentId: "main",
      label: "sample",
      model: "gpt",
      thinking: "high",
      runTimeoutSeconds: 30,
      thread: true,
      mode: "session",
      cleanup: "delete",
      expectsCompletionMessage: false,
      requester: {
        channel: "discord",
        accountId: "acct",
        to: "target",
        threadId: "thread-1",
        groupId: "group-1",
        groupChannel: "chan-1",
        groupSpace: "space-1",
      },
    });
    expect(respond).toHaveBeenCalledWith(true, expect.objectContaining({ workerId: "worker-1" }));
  });

  it("gets and waits on workers via selector rules", async () => {
    let respond = await invoke("workers.get", {});
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ code: ErrorCodes.INVALID_REQUEST, message: "runId, sessionKey, or workerId required" }),
    );

    mocks.getNativeWorker.mockReturnValue({
      workerId: "worker-1",
      runId: "run-1",
      sessionKey: "agent:main:subagent:worker-1",
      status: "running",
      requesterSessionKey: "agent:main:main",
    });
    mocks.callGateway.mockResolvedValue({ status: "ok", endedAt: 123 });

    respond = await invoke("workers.wait", { workerId: "worker-1", timeoutMs: 2500 });
    expect(mocks.callGateway).toHaveBeenCalledWith({
      method: "agent.wait",
      params: { runId: "run-1", timeoutMs: 2500 },
      timeoutMs: 12500,
    });
    expect(respond).toHaveBeenCalledWith(
      true,
      expect.objectContaining({ status: "ok", worker: expect.objectContaining({ workerId: "worker-1" }) }),
    );

    mocks.getNativeWorker.mockReturnValueOnce({
      workerId: "worker-2",
      sessionKey: "agent:main:subagent:worker-2",
      status: "unknown",
      requesterSessionKey: "agent:main:main",
    });
    respond = await invoke("workers.wait", { sessionKey: "agent:main:subagent:worker-2" });
    expect(mocks.callGateway).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith(true, {
      worker: expect.objectContaining({ workerId: "worker-2" }),
      status: "unknown",
    });
  });

  it("cancels, steers, and returns results with proper error handling", async () => {
    mocks.cancelNativeWorker.mockReturnValue({ killed: 1, descendantsKilled: 2 });
    let respond = await invoke("workers.cancel", { workerId: "worker-1", reason: "stop" });
    expect(mocks.cancelNativeWorker).toHaveBeenCalledWith({ workerId: "worker-1", runId: undefined, sessionKey: undefined, reason: "stop" });
    expect(respond).toHaveBeenCalledWith(true, { killed: 1, descendantsKilled: 2 });

    respond = await invoke("workers.steer", { workerId: "worker-1" });
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ code: ErrorCodes.INVALID_REQUEST, message: "message required" }),
    );

    mocks.steerNativeWorker.mockRejectedValue(new Error("worker already finished"));
    respond = await invoke("workers.steer", { workerId: "worker-1", message: "next task" });
    expect(mocks.steerNativeWorker).toHaveBeenCalledWith({
      workerId: "worker-1",
      runId: undefined,
      sessionKey: undefined,
      message: "next task",
    });
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ code: ErrorCodes.UNAVAILABLE, message: "worker already finished" }),
    );

    mocks.getNativeWorkerResult.mockResolvedValue({
      workerId: "worker-1",
      latestResult: "done",
    });
    respond = await invoke("workers.result", { workerId: "worker-1" });
    expect(respond).toHaveBeenCalledWith(true, {
      worker: { workerId: "worker-1", latestResult: "done" },
      result: "done",
    });
  });
});
