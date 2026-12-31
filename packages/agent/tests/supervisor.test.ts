import { jest, describe, test, expect } from "@jest/globals";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, normalizeOllamaBaseUrl } from "../src/config.js";
import { buildOpenCodeConfig, writeOpenCodeConfig } from "../src/opencode.js";
import { buildPrompt, computeBackoffMs, runSupervisor } from "../src/supervisor.js";

function withTempDir(run: (dir: string) => void | Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "rmud3-agent-test-"));
  const finish = () => rmSync(dir, { recursive: true, force: true });
  try {
    const res = run(dir);
    if (res instanceof Promise) return res.finally(finish);
    finish();
  } catch (error) {
    finish();
    throw error;
  }
}

describe("config & opencode config generation", () => {
  test("validates required env vars and normalizes Ollama base URL", () => {
    expect(() => loadConfig({})).toThrow("RMUD3_MCP_URL");
    expect(normalizeOllamaBaseUrl("http://ollama:11434")).toBe("http://ollama:11434/v1");
    expect(normalizeOllamaBaseUrl("http://ollama:11434/v1/")).toBe("http://ollama:11434/v1");
    const cfg = loadConfig({
      RMUD3_MCP_URL: "http://mcp:4100/mcp",
      OLLAMA_URL: "http://ollama:11434",
      OLLAMA_MODEL: "qwen3:8b",
      AGENT_WORKSPACE: "/tmp/ws",
    });
    expect(cfg.mcpToken).toBeUndefined();
    expect(cfg.ollamaUrl).toBe("http://ollama:11434/v1");
    expect(cfg.continueEvery).toBe(1);
  });

  test("writes OpenCode config outside workspace with restrictive permissions", () =>
    withTempDir(dir => {
      const cfg = loadConfig({
        RMUD3_MCP_URL: "http://mcp:4100/mcp",
        OLLAMA_URL: "http://ollama:11434",
        OLLAMA_MODEL: "llama3.1:8b",
        AGENT_WORKSPACE: join(dir, "workspace"),
        OPENCODE_CONFIG_PATH: join(dir, "cfg", "opencode.json"),
      });
      const built = buildOpenCodeConfig(cfg);
      expect(built.model).toBe("ollama/llama3.1:8b");
      expect(built.provider.ollama.options.baseURL).toBe("http://ollama:11434/v1");
      expect(built.mcp.rmud3.headers).toEqual({ "X-Agent-Id": cfg.agentId });
      expect(cfg.agentId.length).toBeGreaterThan(0);
      expect(built.permission).toEqual({ "*": "allow" });

      const withTokenCfg = loadConfig({
        RMUD3_MCP_URL: "http://mcp:4100/mcp",
        RMUD3_MCP_TOKEN: "optional-token",
      });
      const withToken = buildOpenCodeConfig(withTokenCfg);
      expect(withToken.mcp.rmud3.headers).toEqual({
        "X-Agent-Id": withTokenCfg.agentId,
        Authorization: "Bearer optional-token",
      });

      const path = writeOpenCodeConfig(cfg);
      expect(existsSync(path)).toBe(true);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(built);
    })
  );

  test("computes bounded exponential backoff", () => {
    expect(computeBackoffMs(0, 1000, 10000)).toBe(0);
    expect(computeBackoffMs(1, 1000, 10000)).toBe(1000);
    expect(computeBackoffMs(2, 1000, 10000)).toBe(2000);
    expect(computeBackoffMs(3, 1000, 10000)).toBe(4000);
    expect(computeBackoffMs(10, 1000, 10000)).toBe(10000);
  });
});

describe("autonomous supervisor loop", () => {
  test("runs headless turns, rotates --continue, strips RMUD3_MCP_TOKEN, and stops at MAX_ITERATIONS", () =>
    withTempDir(async dir => {
      const calls: Array<{ args: string[]; token?: string; configPath?: string; email?: string; password?: string }> = [];
      const sleeps: number[] = [];
      const logs: Array<Record<string, unknown>> = [];
      const cfg = loadConfig({
        RMUD3_MCP_URL: "http://mcp:4100/mcp",
        RMUD3_MCP_TOKEN: "tok-do-not-leak",
        AGENT_WORKSPACE: join(dir, "ws"),
        OPENCODE_CONFIG_PATH: join(dir, "cfg", "opencode.json"),
        STARTUP_JITTER_MS: "100",
        TURN_PAUSE_MS: "10",
        CONTINUE_EVERY: "2",
        MAX_ITERATIONS: "3",
      });

      const result = await runSupervisor(cfg, new AbortController().signal, {
        random: () => 0.5,
        sleep: async ms => { sleeps.push(ms); },
        fetchSdkCredentials: async () => ({
          url: "http://server:80",
          email: "agent_x@agents.local",
          password: "agent-sdk-password",
        }),
        log: event => logs.push(event),
        runOnce: async (args, opts) => {
          calls.push({
            args,
            token: opts.env.RMUD3_MCP_TOKEN,
            configPath: opts.env.OPENCODE_CONFIG,
            email: opts.env.RMUD3_EMAIL,
            password: opts.env.RMUD3_PASSWORD,
          });
          return { code: 0, signal: null, timedOut: false };
        },
      });

      expect(result).toEqual({ iterations: 3, failures: 0 });
      expect(sleeps[0]).toBe(50);
      expect(calls[0].args.includes("--continue")).toBe(false);
      expect(calls[1].args.includes("--continue")).toBe(true);
      expect(calls[2].args.includes("--continue")).toBe(false);
      expect(calls.every(c =>
        c.token === undefined &&
        c.configPath === cfg.opencodeConfigPath &&
        c.email === "agent_x@agents.local" &&
        c.password === "agent-sdk-password"
      )).toBe(true);
      expect(JSON.stringify(logs)).not.toContain("tok-do-not-leak");
      expect(buildPrompt(cfg, 1)).toContain(cfg.goal);
    })
  );

  test("applies exponential backoff on failures, rotates cleanly on timeouts, and honors STOP_FILE", () =>
    withTempDir(async dir => {
      const stopFile = join(dir, "ws", ".stop");
      const sleeps: number[] = [];
      const logs: Array<Record<string, unknown>> = [];
      const cfg = loadConfig({
        RMUD3_MCP_URL: "http://mcp:4100/mcp",
        AGENT_WORKSPACE: join(dir, "ws"),
        OPENCODE_CONFIG_PATH: join(dir, "cfg", "opencode.json"),
        STARTUP_JITTER_MS: "0",
        BASE_BACKOFF_MS: "100",
        MAX_BACKOFF_MS: "250",
        TURN_PAUSE_MS: "5",
        STOP_FILE: stopFile,
      });

      let attempt = 0;
      const runOnce = jest.fn(async () => {
        attempt++;
        if (attempt === 1) return { code: 1, signal: null, timedOut: false };
        if (attempt === 2) return { code: 1, signal: null, timedOut: false };
        if (attempt === 3) return { code: null, signal: "SIGTERM" as NodeJS.Signals, timedOut: true };
        writeFileSync(stopFile, "stop");
        return { code: 0, signal: null, timedOut: false };
      });

      const result = await runSupervisor(cfg, new AbortController().signal, {
        sleep: async ms => { sleeps.push(ms); },
        log: event => logs.push(event),
        fetchSdkCredentials: async () => undefined,
        runOnce,
      });

      expect(result).toEqual({ iterations: 4, failures: 0 });
      expect(sleeps).toEqual([100, 200, 5, 5]);
      expect(logs.some(e => e.event === "turn_rotated")).toBe(true);
    })
  );

  test("waits for SDK credentials when MCP starts late", () =>
    withTempDir(async dir => {
      const cfg = loadConfig({
        RMUD3_MCP_URL: "http://mcp:4100/mcp",
        AGENT_WORKSPACE: dir,
        OPENCODE_CONFIG_PATH: join(dir, "opencode.json"),
        STARTUP_JITTER_MS: "0",
        MAX_ITERATIONS: "1",
      });
      let attempts = 0;
      const result = await runSupervisor(cfg, new AbortController().signal, {
        sleep: async () => {},
        log: () => {},
        fetchSdkCredentials: async () => {
          if (++attempts === 1) throw new Error("MCP unavailable");
          return { url: "http://server", email: "a@example.com", password: "pw" };
        },
        runOnce: async (_, { env }) => {
          expect(env.RMUD3_EMAIL).toBe("a@example.com");
          expect(env.RMUD3_PASSWORD).toBe("pw");
          return { code: 0, signal: null, timedOut: false };
        },
      });
      expect(attempts).toBe(2);
      expect(result).toEqual({ iterations: 1, failures: 0 });
    })
  );

  test("stops cleanly on AbortSignal", () =>
    withTempDir(async dir => {
      const abort = new AbortController();
      const cfg = loadConfig({
        RMUD3_MCP_URL: "http://mcp:4100/mcp",
        AGENT_WORKSPACE: join(dir, "ws"),
        OPENCODE_CONFIG_PATH: join(dir, "cfg", "opencode.json"),
        STARTUP_JITTER_MS: "0",
      });

      const result = await runSupervisor(cfg, abort.signal, {
        sleep: async () => {},
        log: () => {},
        fetchSdkCredentials: async () => undefined,
        runOnce: async () => {
          abort.abort();
          return { code: null, signal: "SIGTERM", timedOut: false };
        },
      });

      expect(result.iterations).toBe(1);
    })
  );
});
