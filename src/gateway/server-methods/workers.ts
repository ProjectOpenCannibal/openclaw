import {
  cancelNativeWorker,
  getNativeWorker,
  getNativeWorkerResult,
  spawnNativeWorker,
  steerNativeWorker,
} from "../../agents/native-workers.js";
import { callGateway } from "../call.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type { GatewayRequestHandlers } from "./types.js";

function invalid(message: string) {
  return errorShape(ErrorCodes.INVALID_REQUEST, message);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function requireSelector(params: Record<string, unknown>) {
  const runId = readString(params.runId);
  const sessionKey = readString(params.sessionKey);
  const workerId = readString(params.workerId);
  if (!runId && !sessionKey && !workerId) {
    return { error: "runId, sessionKey, or workerId required" };
  }
  return { runId, sessionKey, workerId };
}

export const workersHandlers: GatewayRequestHandlers = {
  "workers.spawn": async ({ params, respond }) => {
    const requesterSessionKey = readString(params.requesterSessionKey);
    const task = readString(params.task);
    if (!requesterSessionKey) {
      respond(false, undefined, invalid("requesterSessionKey required"));
      return;
    }
    if (!task) {
      respond(false, undefined, invalid("task required"));
      return;
    }
    try {
      const result = await spawnNativeWorker({
        requesterSessionKey,
        task,
        agentId: readString(params.agentId),
        label: readString(params.label),
        model: readString(params.model),
        thinking: readString(params.thinking),
        runTimeoutSeconds:
          typeof params.runTimeoutSeconds === "number" ? params.runTimeoutSeconds : undefined,
        thread: readOptionalBoolean(params.thread),
        mode: params.mode === "session" ? "session" : params.mode === "run" ? "run" : undefined,
        cleanup: params.cleanup === "delete" ? "delete" : params.cleanup === "keep" ? "keep" : undefined,
        expectsCompletionMessage: readOptionalBoolean(params.expectsCompletionMessage),
        requester: {
          channel: readString(params.channel),
          accountId: readString(params.accountId),
          to: readString(params.to),
          threadId: readString(params.threadId),
          groupId: readString(params.groupId) ?? null,
          groupChannel: readString(params.groupChannel) ?? null,
          groupSpace: readString(params.groupSpace) ?? null,
        },
      });
      respond(true, result);
    } catch (error) {
      respond(false, undefined, errorShape(ErrorCodes.INTERNAL_ERROR, String(error)));
    }
  },
  "workers.get": async ({ params, respond }) => {
    const selector = requireSelector(params);
    if ("error" in selector) {
      respond(false, undefined, invalid(selector.error));
      return;
    }
    const worker = getNativeWorker(selector);
    respond(true, { worker: worker ?? null });
  },
  "workers.wait": async ({ params, respond }) => {
    const selector = requireSelector(params);
    if ("error" in selector) {
      respond(false, undefined, invalid(selector.error));
      return;
    }
    const worker = getNativeWorker(selector);
    if (!worker?.runId) {
      respond(true, { worker: worker ?? null, status: worker?.status ?? "unknown" });
      return;
    }
    const wait = await callGateway<{ status?: string; error?: string; startedAt?: number; endedAt?: number }>({
      method: "agent.wait",
      params: {
        runId: worker.runId,
        ...(typeof params.timeoutMs === "number" ? { timeoutMs: params.timeoutMs } : {}),
      },
      timeoutMs: (typeof params.timeoutMs === "number" ? params.timeoutMs : 30_000) + 10_000,
    });
    respond(true, { worker: getNativeWorker({ runId: worker.runId, sessionKey: worker.sessionKey }), ...wait });
  },
  "workers.cancel": async ({ params, respond }) => {
    const selector = requireSelector(params);
    if ("error" in selector) {
      respond(false, undefined, invalid(selector.error));
      return;
    }
    const outcome = cancelNativeWorker({
      workerId: selector.workerId,
      runId: selector.runId,
      sessionKey: selector.sessionKey,
      reason: readString(params.reason),
    });
    respond(true, outcome);
  },
  "workers.steer": async ({ params, respond }) => {
    const selector = requireSelector(params);
    const message = readString(params.message);
    if ("error" in selector) {
      respond(false, undefined, invalid(selector.error));
      return;
    }
    if (!message) {
      respond(false, undefined, invalid("message required"));
      return;
    }
    try {
      const outcome = await steerNativeWorker({
        workerId: selector.workerId,
        runId: selector.runId,
        sessionKey: selector.sessionKey,
        message,
      });
      respond(true, outcome);
    } catch (error) {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, error instanceof Error ? error.message : String(error)));
    }
  },
  "workers.result": async ({ params, respond }) => {
    const selector = requireSelector(params);
    if ("error" in selector) {
      respond(false, undefined, invalid(selector.error));
      return;
    }
    const result = await getNativeWorkerResult(selector);
    respond(true, { worker: result ?? null, result: result?.latestResult ?? null });
  },
};
