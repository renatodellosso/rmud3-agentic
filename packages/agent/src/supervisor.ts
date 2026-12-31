import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import type { AgentConfig } from "./config.js";
import { writeOpenCodeConfig } from "./opencode.js";

export type RunResult = {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
};

export type SdkCredentials = {
  url: string;
  email: string;
  password: string;
  username?: string;
};

export type SupervisorDeps = {
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
  fetchSdkCredentials?: (config: AgentConfig) => Promise<SdkCredentials | undefined>;
  runOnce?: (args: string[], options: {
    bin: string;
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    signal: AbortSignal;
  }) => Promise<RunResult>;
  log?: (event: Record<string, unknown>) => void;
};

export async function defaultFetchSdkCredentials(config: AgentConfig): Promise<SdkCredentials | undefined> {
  const credsUrl = new URL("/sdk-credentials", config.mcpUrl);
  const res = await fetch(credsUrl, {
    signal: AbortSignal.timeout(15_000),
    headers: {
      "X-Agent-Id": config.agentId,
      ...(config.mcpToken ? { Authorization: `Bearer ${config.mcpToken}` } : {}),
    },
  });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`SDK credential request returned HTTP ${res.status}`);
  const data = await res.json() as Partial<SdkCredentials>;
  if (typeof data.email !== "string" || !data.email.trim() ||
      typeof data.password !== "string" || !data.password.trim() ||
      typeof data.url !== "string" || !data.url.trim()) {
    throw new Error("Incomplete SDK credentials");
  }
  return {
    url: data.url,
    email: data.email,
    password: data.password,
    ...(typeof data.username === "string" ? { username: data.username } : {}),
  };
}

export function defaultSleep(ms: number, signal: AbortSignal) {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise<void>(resolve => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function defaultRunOnce(
  args: string[],
  options: {
    bin: string;
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    signal: AbortSignal;
  }
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const child = spawn(options.bin, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: "inherit",
    });

    const stopChild = () => {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, 5_000);
      killTimer.unref();
    };

    const onAbort = () => stopChild();
    options.signal.addEventListener("abort", onAbort, { once: true });

    const timeout = options.timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          stopChild();
        }, options.timeoutMs)
      : undefined;
    timeout?.unref();

    const cleanup = () => {
      if (timeout) clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      options.signal.removeEventListener("abort", onAbort);
    };

    child.once("error", error => {
      cleanup();
      reject(error);
    });
    child.once("exit", (code, signal) => {
      cleanup();
      resolve({ code, signal, timedOut });
    });
  });
}

export function buildPrompt(config: AgentConfig, iteration: number): string {
  const header = config.promptFile && existsSync(config.promptFile)
    ? readFileSync(config.promptFile, "utf8").trim()
    : [
        "You are an autonomous RMUD3 player running unattended.",
        "Use the `rmud3` MCP tools to play, and use your workspace to store anything you want to remember or to write and run Node bots using `@rmud3/sdk`.",
        "Run SDK bots in the foreground with a timeout so their output returns to you when they exit. Do not call MCP tools while an SDK bot holds the same character session; call `observe` after the bot exits.",
        "Discover everything about the game through play.",
      ].join(" ");
  const turn = iteration === 1
    ? `Goal: ${config.goal}`
    : `Continue autonomously toward your goal: ${config.goal}. Check your workspace if you saved notes or scripts.`;
  return `${header}\n\n${turn}`;
}

export function computeBackoffMs(failures: number, baseMs: number, maxMs: number): number {
  if (failures <= 0) return 0;
  const exp = Math.min(failures - 1, 10);
  return Math.min(maxMs, baseMs * (2 ** exp));
}

export async function runSupervisor(
  config: AgentConfig,
  signal: AbortSignal,
  deps: SupervisorDeps = {}
) {
  const sleep = deps.sleep ?? defaultSleep;
  const random = deps.random ?? Math.random;
  const fetchSdkCredentials = deps.fetchSdkCredentials ?? defaultFetchSdkCredentials;
  const runOnce = deps.runOnce ?? defaultRunOnce;
  const log = deps.log ?? (event => console.log(JSON.stringify(event)));

  mkdirSync(config.workspace, { recursive: true });
  const configPath = writeOpenCodeConfig(config);
  let sdkCreds: SdkCredentials | undefined;

  const jitterMs = config.startupJitterMs > 0 ? Math.floor(random() * config.startupJitterMs) : 0;
  if (jitterMs > 0) {
    log({ event: "startup_jitter", jitterMs });
    await sleep(jitterMs, signal);
  }

  let iteration = 0;
  let failures = 0;

  while (!signal.aborted) {
    if (existsSync(config.stopFile)) {
      log({ event: "stop_file_detected", stopFile: config.stopFile });
      break;
    }
    if (config.maxIterations !== undefined && iteration >= config.maxIterations) {
      log({ event: "max_iterations_reached", iterations: iteration });
      break;
    }

    try {
      sdkCreds ??= await fetchSdkCredentials(config);
    } catch {
      failures++;
      const backoffMs = computeBackoffMs(failures, config.baseBackoffMs, config.maxBackoffMs);
      log({ event: "sdk_credentials_failed", failures, backoffMs });
      await sleep(backoffMs, signal);
      continue;
    }
    if (signal.aborted) break;
    iteration++;
    const shouldContinue = config.continueEvery > 1 && (iteration - 1) % config.continueEvery !== 0;
    const args = ["run", "--format", "json"];
    if (shouldContinue) args.push("--continue");
    args.push(buildPrompt(config, iteration));

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      OPENCODE_CONFIG: configPath,
      ...(sdkCreds ? {
        RMUD3_URL: process.env.RMUD3_URL || sdkCreds.url,
        RMUD3_EMAIL: sdkCreds.email,
        RMUD3_PASSWORD: sdkCreds.password,
      } : {}),
    };
    // Keep the MCP bearer token out of agent-executed subprocesses.
    delete env.RMUD3_MCP_TOKEN;

    const startedAt = Date.now();
    log({ event: "turn_start", iteration, continued: shouldContinue });

    let ok = false;
    let timedOut = false;
    let outcome: Record<string, unknown> = {};
    try {
      const result = await runOnce(args, {
        bin: config.opencodeBin,
        cwd: config.workspace,
        env,
        timeoutMs: config.runTimeoutMs,
        signal,
      });
      timedOut = result.timedOut;
      ok = result.code === 0 && !timedOut;
      outcome = result;
    } catch (error) {
      outcome = { error: error instanceof Error ? error.message : String(error) };
    }

    const elapsedMs = Date.now() - startedAt;
    if (signal.aborted) {
      log({ event: "turn_aborted", iteration, elapsedMs });
      break;
    }

    if (ok) {
      failures = 0;
      log({ event: "turn_complete", iteration, elapsedMs });
      await sleep(config.turnPauseMs, signal);
    } else if (timedOut) {
      failures = 0;
      log({ event: "turn_rotated", iteration, elapsedMs, ...outcome });
      await sleep(config.turnPauseMs, signal);
    } else {
      failures++;
      const backoffMs = computeBackoffMs(failures, config.baseBackoffMs, config.maxBackoffMs);
      log({ event: "turn_failed", iteration, elapsedMs, failures, backoffMs, ...outcome });
      await sleep(backoffMs, signal);
    }
  }

  return { iterations: iteration, failures };
}
