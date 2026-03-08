# Native worker runtime API

OpenClaw plugins can now manage real native subagent-backed workers through the gateway-backed plugin runtime.

Available runtime methods under `runtime.subagent`:

- `spawnWorker({ requesterSessionKey, task, ... })`
- `getWorker({ workerId | runId | sessionKey })`
- `waitForWorker({ workerId | runId | sessionKey, timeoutMs? })`
- `cancelWorker({ workerId | runId | sessionKey, reason? })`
- `steerWorker({ workerId | runId | sessionKey, message })`
- `getWorkerResult({ workerId | runId | sessionKey })`

Behavior notes:

- Workers are real native subagent sessions, not synthetic plugin-side records.
- Each spawned worker gets a durable `workerId` plus the usual `runId` and `childSessionKey`.
- Session metadata stores native worker linkage so plugins can recover worker identity from the session side.
- `steerWorker` restarts the active worker run while preserving worker/session identity.
- `getWorkerResult` returns the latest frozen completion output when available, falling back to the latest assistant reply in the worker session.
