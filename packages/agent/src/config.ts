import { join } from "node:path";
import { hostname, tmpdir } from "node:os";

export type AgentConfig = {
  agentId: string;
  mcpUrl: string;
  mcpToken?: string;
  ollamaUrl: string;
  ollamaModel: string;
  goal: string;
  workspace: string;
  opencodeBin: string;
  opencodeConfigPath: string;
  promptFile?: string;
  startupJitterMs: number;
  runTimeoutMs: number;
  turnPauseMs: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
  maxIterations?: number;
  continueEvery: number;
  stopFile: string;
};

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${key}`);
  return value;
}

function nonNegInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${key} must be a non-negative integer`);
  }
  return parsed;
}

export function normalizeOllamaBaseUrl(url: string): string {
  const trimmed = url.replace(/\/+$/, "");
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AgentConfig {
  const workspace = env.AGENT_WORKSPACE?.trim() || "/workspace";
  const maxIterRaw = env.MAX_ITERATIONS?.trim();
  let maxIterations: number | undefined;
  if (maxIterRaw) {
    const parsed = Number(maxIterRaw);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      throw new Error("MAX_ITERATIONS must be a positive integer");
    }
    maxIterations = parsed;
  }

  return {
    agentId: env.RMUD3_AGENT_ID?.trim() || hostname(),
    mcpUrl: required(env, "RMUD3_MCP_URL"),
    mcpToken: env.RMUD3_MCP_TOKEN?.trim() || undefined,
    ollamaUrl: normalizeOllamaBaseUrl(env.OLLAMA_URL?.trim() || "http://ollama:11434"),
    ollamaModel: env.OLLAMA_MODEL?.trim() || "qwen3:8b",
    goal: env.AGENT_GOAL?.trim() || "Explore RMUD3, survive, improve your character, and build any notes or SDK bots you find useful in your workspace.",
    workspace,
    opencodeBin: env.OPENCODE_BIN?.trim() || "opencode",
    opencodeConfigPath: env.OPENCODE_CONFIG_PATH?.trim() || join(tmpdir(), "rmud3-agent", "opencode.json"),
    promptFile: env.AGENT_PROMPT_FILE?.trim() || undefined,
    startupJitterMs: nonNegInt(env, "STARTUP_JITTER_MS", 30_000),
    runTimeoutMs: nonNegInt(env, "RUN_TIMEOUT_MS", 600_000),
    turnPauseMs: nonNegInt(env, "TURN_PAUSE_MS", 5_000),
    baseBackoffMs: nonNegInt(env, "BASE_BACKOFF_MS", 5_000),
    maxBackoffMs: nonNegInt(env, "MAX_BACKOFF_MS", 120_000),
    maxIterations,
    continueEvery: Math.max(1, nonNegInt(env, "CONTINUE_EVERY", 1)),
    stopFile: env.STOP_FILE?.trim() || join(workspace, ".stop"),
  };
}
