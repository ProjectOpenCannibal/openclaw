import type { PluginRuntimeChannel } from "./types-channel.js";
import type { PluginRuntimeCore, RuntimeLogger } from "./types-core.js";

export type { RuntimeLogger };

// ── Subagent runtime types ──────────────────────────────────────────

export type SubagentRunParams = {
  sessionKey: string;
  message: string;
  extraSystemPrompt?: string;
  lane?: string;
  deliver?: boolean;
  idempotencyKey?: string;
};

export type SubagentRunResult = {
  runId: string;
};

export type SubagentWaitParams = {
  runId: string;
  timeoutMs?: number;
};

export type SubagentWaitResult = {
  status: "ok" | "error" | "timeout";
  error?: string;
};

export type SubagentGetSessionMessagesParams = {
  sessionKey: string;
  limit?: number;
};

export type SubagentGetSessionMessagesResult = {
  messages: unknown[];
};

/** @deprecated Use SubagentGetSessionMessagesParams. */
export type SubagentGetSessionParams = SubagentGetSessionMessagesParams;

/** @deprecated Use SubagentGetSessionMessagesResult. */
export type SubagentGetSessionResult = SubagentGetSessionMessagesResult;

export type SubagentDeleteSessionParams = {
  sessionKey: string;
  deleteTranscript?: boolean;
};

export type NativeWorkerSpawnParams = {
  requesterSessionKey: string;
  task: string;
  agentId?: string;
  label?: string;
  model?: string;
  thinking?: string;
  runTimeoutSeconds?: number;
  thread?: boolean;
  mode?: "run" | "session";
  cleanup?: "delete" | "keep";
  expectsCompletionMessage?: boolean;
  channel?: string;
  accountId?: string;
  to?: string;
  threadId?: string;
  groupId?: string;
  groupChannel?: string;
  groupSpace?: string;
};

export type NativeWorkerSpawnResult = {
  status: "accepted" | "forbidden" | "error";
  workerId: string;
  childSessionKey?: string;
  runId?: string;
  mode?: "run" | "session";
  note?: string;
  modelApplied?: boolean;
  error?: string;
};

export type NativeWorkerSelector = {
  workerId?: string;
  runId?: string;
  sessionKey?: string;
};

export type NativeWorkerWaitParams = NativeWorkerSelector & { timeoutMs?: number };
export type NativeWorkerCancelParams = NativeWorkerSelector & { reason?: string };
export type NativeWorkerSteerParams = NativeWorkerSelector & { message: string };

export type PluginRuntime = PluginRuntimeCore & {
  subagent: {
    run: (params: SubagentRunParams) => Promise<SubagentRunResult>;
    waitForRun: (params: SubagentWaitParams) => Promise<SubagentWaitResult>;
    getSessionMessages: (
      params: SubagentGetSessionMessagesParams,
    ) => Promise<SubagentGetSessionMessagesResult>;
    /** @deprecated Use getSessionMessages. */
    getSession: (params: SubagentGetSessionParams) => Promise<SubagentGetSessionResult>;
    deleteSession: (params: SubagentDeleteSessionParams) => Promise<void>;
    spawnWorker: (params: NativeWorkerSpawnParams) => Promise<NativeWorkerSpawnResult>;
    getWorker: (params: NativeWorkerSelector) => Promise<{ worker: unknown | null }>;
    waitForWorker: (params: NativeWorkerWaitParams) => Promise<{ worker: unknown | null; status?: string; error?: string }>;
    cancelWorker: (params: NativeWorkerCancelParams) => Promise<{ killed: number; descendantsKilled?: number }>;
    steerWorker: (params: NativeWorkerSteerParams) => Promise<{ workerId: string; previousRunId: string; runId: string; sessionKey: string }>;
    getWorkerResult: (params: NativeWorkerSelector) => Promise<{ worker: unknown | null; result: string | null }>;
  };
  channel: PluginRuntimeChannel;
};
