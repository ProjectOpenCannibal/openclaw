import crypto from "node:crypto";
import { clearSessionQueues } from "../auto-reply/reply/queue.js";
import { loadConfig } from "../config/config.js";
import {
  loadSessionStore,
  resolveStorePath,
  type SessionEntry,
  type SessionNativeWorkerMeta,
  updateSessionStore,
} from "../config/sessions.js";
import { callGateway } from "../gateway/call.js";
import { parseAgentSessionKey } from "../routing/session-key.js";
import { INTERNAL_MESSAGE_CHANNEL } from "../utils/message-channel.js";
import { captureSubagentCompletionReply } from "./subagent-announce.js";
import { AGENT_LANE_SUBAGENT } from "./lanes.js";
import { abortEmbeddedPiRun } from "./pi-embedded.js";
import {
  clearSubagentRunSteerRestart,
  getLatestSubagentRunForChildSession,
  getLatestSubagentRunForWorkerId,
  getSubagentRun,
  listDescendantRunsForRequester,
  markSubagentRunForSteerRestart,
  markSubagentRunTerminated,
  replaceSubagentRunAfterSteer,
} from "./subagent-registry.js";
import { spawnSubagentDirect, type SpawnSubagentMode } from "./subagent-spawn.js";

const STEER_ABORT_SETTLE_TIMEOUT_MS = 5_000;

function resolveSessionStorePathForKey(sessionKey: string) {
  const cfg = loadConfig();
  const agentId = parseAgentSessionKey(sessionKey)?.agentId;
  return resolveStorePath(cfg.session?.store, { agentId });
}

async function updateNativeWorkerSessionMeta(params: {
  sessionKey: string;
  mutate: (current: SessionNativeWorkerMeta | undefined, entry: SessionEntry | undefined) => SessionNativeWorkerMeta | undefined;
}) {
  const storePath = resolveSessionStorePathForKey(params.sessionKey);
  await updateSessionStore(storePath, (store) => {
    const existing = store[params.sessionKey];
    if (!existing) {
      return null;
    }
    const nextMeta = params.mutate(existing.nativeWorker, existing);
    const next: SessionEntry = { ...existing };
    if (nextMeta) {
      next.nativeWorker = nextMeta;
    } else {
      delete next.nativeWorker;
    }
    store[params.sessionKey] = next;
    return next;
  });
}

function readSessionEntry(sessionKey: string): SessionEntry | undefined {
  const storePath = resolveSessionStorePathForKey(sessionKey);
  const store = loadSessionStore(storePath);
  return store[sessionKey];
}

export type NativeWorkerSummary = {
  workerId: string;
  runId?: string;
  sessionKey: string;
  requesterSessionKey: string;
  status: "running" | "ok" | "error" | "timeout" | "unknown";
  createdAt?: number;
  startedAt?: number;
  endedAt?: number;
  label?: string;
  task?: string;
  cleanup?: "delete" | "keep";
  mode?: SpawnSubagentMode;
  outcome?: { status: "ok" | "error" | "timeout"; error?: string };
  latestResult?: string | null;
};

function summarizeWorkerFromRun(run: ReturnType<typeof getSubagentRun>): NativeWorkerSummary | null {
  if (!run) {
    return null;
  }
  return {
    workerId: run.workerId ?? run.runId,
    runId: run.runId,
    sessionKey: run.childSessionKey,
    requesterSessionKey: run.requesterSessionKey,
    status: typeof run.endedAt !== "number" ? "running" : (run.outcome?.status ?? "unknown"),
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    label: run.label,
    task: run.task,
    cleanup: run.cleanup,
    mode: run.spawnMode,
    outcome: run.outcome,
    latestResult: run.frozenResultText ?? run.fallbackFrozenResultText ?? null,
  };
}

export async function spawnNativeWorker(params: {
  requesterSessionKey: string;
  task: string;
  requester?: {
    channel?: string;
    accountId?: string;
    to?: string;
    threadId?: string | number;
    groupId?: string | null;
    groupChannel?: string | null;
    groupSpace?: string | null;
  };
  agentId?: string;
  label?: string;
  model?: string;
  thinking?: string;
  runTimeoutSeconds?: number;
  thread?: boolean;
  mode?: SpawnSubagentMode;
  cleanup?: "delete" | "keep";
  expectsCompletionMessage?: boolean;
}) {
  const workerId = `worker_${crypto.randomUUID()}`;
  const result = await spawnSubagentDirect(
    {
      task: params.task,
      workerId,
      agentId: params.agentId,
      label: params.label,
      model: params.model,
      thinking: params.thinking,
      runTimeoutSeconds: params.runTimeoutSeconds,
      thread: params.thread,
      mode: params.mode,
      cleanup: params.cleanup,
      expectsCompletionMessage: params.expectsCompletionMessage,
    },
    {
      agentSessionKey: params.requesterSessionKey,
      agentChannel: params.requester?.channel,
      agentAccountId: params.requester?.accountId,
      agentTo: params.requester?.to,
      agentThreadId: params.requester?.threadId,
      agentGroupId: params.requester?.groupId,
      agentGroupChannel: params.requester?.groupChannel,
      agentGroupSpace: params.requester?.groupSpace,
    },
  );
  if (result.status !== "accepted" || !result.childSessionKey || !result.runId) {
    return { ...result, workerId };
  }
  await updateNativeWorkerSessionMeta({
    sessionKey: result.childSessionKey,
    mutate: (current) => ({
      workerId,
      requesterSessionKey: params.requesterSessionKey,
      initialRunId: current?.initialRunId ?? result.runId!,
      latestRunId: result.runId!,
      createdAt: current?.createdAt ?? Date.now(),
      label: params.label?.trim() || undefined,
      mode: result.mode,
      cleanup: params.cleanup === "delete" || params.cleanup === "keep" ? params.cleanup : "keep",
    }),
  });
  return { ...result, workerId };
}

export function getNativeWorker(params: { workerId?: string; runId?: string; sessionKey?: string }) {
  const run = params.runId
    ? getSubagentRun(params.runId)
    : params.sessionKey
      ? getLatestSubagentRunForChildSession(params.sessionKey)
      : params.workerId
        ? getLatestSubagentRunForWorkerId(params.workerId)
        : undefined;
  if (run) {
    if (params.workerId && run.workerId !== params.workerId) {
      return null;
    }
    return summarizeWorkerFromRun(run);
  }
  if (params.sessionKey) {
    const entry = readSessionEntry(params.sessionKey);
    const meta = entry?.nativeWorker;
    if (!meta) {
      return null;
    }
    if (params.workerId && meta.workerId !== params.workerId) {
      return null;
    }
    return {
      workerId: meta.workerId,
      runId: meta.latestRunId,
      sessionKey: params.sessionKey,
      requesterSessionKey: meta.requesterSessionKey,
      status: "unknown",
      createdAt: meta.createdAt,
      label: meta.label,
      cleanup: meta.cleanup,
      mode: meta.mode,
    } satisfies NativeWorkerSummary;
  }
  return null;
}

export async function getNativeWorkerResult(params: {
  workerId?: string;
  runId?: string;
  sessionKey?: string;
}) {
  const worker = getNativeWorker(params);
  if (!worker) {
    return null;
  }
  const run = worker.runId ? getSubagentRun(worker.runId) : undefined;
  let resultText = run?.frozenResultText ?? run?.fallbackFrozenResultText;
  if (!resultText && worker.sessionKey) {
    resultText = (await captureSubagentCompletionReply(worker.sessionKey)) ?? null;
  }
  return {
    ...worker,
    latestResult: resultText ?? null,
  };
}

export function cancelNativeWorker(params: {
  workerId?: string;
  runId?: string;
  sessionKey?: string;
  reason?: string;
}) {
  const targetRun = params.runId
    ? getSubagentRun(params.runId)
    : params.sessionKey
      ? getLatestSubagentRunForChildSession(params.sessionKey)
      : params.workerId
        ? getLatestSubagentRunForWorkerId(params.workerId)
        : undefined;
  const sessionKey = params.sessionKey ?? targetRun?.childSessionKey;
  const sessionEntry = sessionKey ? readSessionEntry(sessionKey) : undefined;
  const sessionId = sessionEntry?.sessionId?.trim() || undefined;
  if (sessionId) {
    abortEmbeddedPiRun(sessionId);
    clearSessionQueues([sessionKey, sessionId]);
  }
  const killed = markSubagentRunTerminated({ runId: params.runId, childSessionKey: sessionKey, reason: params.reason });
  const descendants = sessionKey ? listDescendantRunsForRequester(sessionKey) : [];
  let descendantsKilled = 0;
  for (const child of descendants) {
    descendantsKilled += markSubagentRunTerminated({ runId: child.runId, reason: params.reason });
  }
  return { killed, descendantsKilled };
}

export async function steerNativeWorker(params: {
  workerId?: string;
  runId?: string;
  sessionKey?: string;
  message: string;
}) {
  const targetRun = params.runId
    ? getSubagentRun(params.runId)
    : params.sessionKey
      ? getLatestSubagentRunForChildSession(params.sessionKey)
      : params.workerId
        ? getLatestSubagentRunForWorkerId(params.workerId)
        : undefined;
  if (!targetRun) {
    throw new Error("worker not found");
  }
  if (typeof targetRun.endedAt === "number") {
    throw new Error("worker already finished");
  }

  markSubagentRunForSteerRestart(targetRun.runId);
  const sessionEntry = readSessionEntry(targetRun.childSessionKey);
  const sessionId = sessionEntry?.sessionId?.trim() || undefined;
  if (sessionId) {
    abortEmbeddedPiRun(sessionId);
  }
  clearSessionQueues([targetRun.childSessionKey, sessionId]);
  try {
    await callGateway({
      method: "agent.wait",
      params: { runId: targetRun.runId, timeoutMs: STEER_ABORT_SETTLE_TIMEOUT_MS },
      timeoutMs: STEER_ABORT_SETTLE_TIMEOUT_MS + 2_000,
    });
  } catch {
    // best effort
  }

  const idempotencyKey = crypto.randomUUID();
  let nextRunId = idempotencyKey;
  try {
    const response = await callGateway<{ runId: string }>({
      method: "agent",
      params: {
        message: params.message,
        sessionKey: targetRun.childSessionKey,
        sessionId,
        idempotencyKey,
        deliver: false,
        channel: INTERNAL_MESSAGE_CHANNEL,
        lane: AGENT_LANE_SUBAGENT,
        timeout: 0,
      },
      timeoutMs: 10_000,
    });
    if (typeof response?.runId === "string" && response.runId) {
      nextRunId = response.runId;
    }
  } catch (error) {
    clearSubagentRunSteerRestart(targetRun.runId);
    throw error;
  }

  replaceSubagentRunAfterSteer({
    previousRunId: targetRun.runId,
    nextRunId,
    fallback: targetRun,
    runTimeoutSeconds: targetRun.runTimeoutSeconds ?? 0,
  });
  await updateNativeWorkerSessionMeta({
    sessionKey: targetRun.childSessionKey,
    mutate: (current) =>
      current
        ? {
            ...current,
            latestRunId: nextRunId,
          }
        : undefined,
  });
  return {
    workerId: targetRun.workerId ?? targetRun.runId,
    previousRunId: targetRun.runId,
    runId: nextRunId,
    sessionKey: targetRun.childSessionKey,
  };
}
