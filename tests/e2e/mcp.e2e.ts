import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createClient } from "@rmud3/sdk";
import { test, expect } from "./fixtures";

type ToolResponse = {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, any>;
};

async function parseSseOrJson(response: Response) {
  const text = await response.text();
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("text/event-stream")) {
    const line = text.split("\n").find(l => l.startsWith("data: "));
    assert.ok(line, "Expected SSE data line in response: " + text);
    return JSON.parse(line.slice(6));
  }
  return JSON.parse(text);
}

class McpHttpClient {
  sessionId?: string;
  private nextId = 1;

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly agentId?: string
  ) {}

  private headers() {
    return {
      Authorization: `Bearer ${this.token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(this.agentId ? { "X-Agent-Id": this.agentId } : {}),
      ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
    };
  }

  async request(method: string, params: Record<string, unknown> = {}) {
    const response = await fetch(this.url, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params }),
    });
    assert.ok(response.ok, `MCP ${method} failed with HTTP ${response.status}`);
    const sid = response.headers.get("mcp-session-id");
    if (sid) this.sessionId = sid;
    const payload = await parseSseOrJson(response);
    assert.equal(payload.error, undefined, `MCP ${method} error: ${JSON.stringify(payload.error)}`);
    return payload.result;
  }

  async initialize() {
    await this.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "mcp-e2e", version: "0.1.0" },
    });
    const notify = await fetch(this.url, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    assert.ok(notify.ok, `MCP initialized notification failed: HTTP ${notify.status}`);
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<ToolResponse> {
    return await this.request("tools/call", { name, arguments: args });
  }

  async close() {
    if (!this.sessionId) return;
    await fetch(this.url, { method: "DELETE", headers: this.headers() }).catch(() => undefined);
    this.sessionId = undefined;
  }
}

async function startMcp(gameUrl: string, agents: unknown[], extraEnv: Record<string, string> = {}) {
  const child = spawn(process.execPath, ["packages/mcp/dist/main.js"], {
    env: {
      ...process.env,
      RMUD3_URL: gameUrl,
      RMUD3_MCP_HOST: "127.0.0.1",
      RMUD3_MCP_PORT: "0",
      ...(agents.length ? { RMUD3_MCP_AGENTS: JSON.stringify(agents) } : {}),
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("MCP server startup timeout")), 10_000);
    let out = "";
    child.stdout.on("data", chunk => {
      out += chunk.toString();
      const match = /RMUD3 MCP listening on (http:\/\/\S+)/.exec(out);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once("exit", code => {
      clearTimeout(timer);
      reject(new Error(`MCP exited during startup with code ${code}`));
    });
  });
  return {
    url,
    healthUrl: url.replace(/\/mcp$/, "/healthz"),
    async stop() {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await once(child, "exit");
      }
    },
  };
}

test("shared HTTP MCP server enforces per-agent isolation and plays a full game loop", async ({ game }) => {
  const setup = createClient({ url: game.url });
  try {
    assert.ok((await setup.signUp("mcpa@example.com", "McpAlpha", "password-alpha")).sessionId);
    setup.disconnect();
    const setupB = createClient({ url: game.url });
    try {
      assert.ok((await setupB.signUp("mcpb@example.com", "McpBeta", "password-beta")).sessionId);
    } finally {
      setupB.disconnect();
    }
  } finally {
    setup.disconnect();
  }

  const mcp = await startMcp(game.url, [
    { id: "alpha", token: "alpha-token", credentials: { email: "mcpa@example.com", password: "password-alpha" } },
    { id: "beta", token: "beta-token", credentials: { email: "mcpb@example.com", password: "password-beta" } },
  ]);
  const alpha = new McpHttpClient(mcp.url, "alpha-token");
  const beta = new McpHttpClient(mcp.url, "beta-token");
  try {
    expect((await fetch(mcp.url, { method: "POST", body: "{}" })).status).toBe(401);
    await alpha.initialize();
    await beta.initialize();

    const hijack = await fetch(mcp.url, {
      method: "POST",
      headers: {
        Authorization: "Bearer beta-token",
        "Content-Type": "application/json",
        "mcp-session-id": alpha.sessionId!,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list", params: {} }),
    });
    expect(hijack.status).toBe(403);

    const createdA = await alpha.call("create_save", { saveName: "Alpha", difficulty: "Normal" });
    expect(createdA.isError).toBeFalsy();
    const createdB = await beta.call("create_save", { saveName: "Beta", difficulty: "Normal" });
    expect(createdB.isError).toBeFalsy();

    let stateA = createdA.structuredContent!.state;

    // Stale revision rejected locally with a fresh revision returned
    const stale = await alpha.call("move", { exitId: "town-square", observedRevision: 9999 });
    expect(stale.isError).toBe(true);
    expect(stale.structuredContent!.code).toBe("STALE_STATE");
    expect(stale.structuredContent!.retryHint).toBe("replan_with_new_revision");
    stateA = stale.structuredContent!.state;

    // logOnly interaction at docks
    const signPost = stateA.location.entities.find((e: any) => e.name === "Sign Post");
    assert.ok(signPost);
    const openSign = await alpha.call("start_interaction", { entityId: signPost._id, observedRevision: stateA.revision });
    expect(openSign.isError).toBeFalsy();
    stateA = openSign.structuredContent!.state;
    const read = await alpha.call("choose_interaction_action", {
      entityId: signPost._id,
      actionId: "readSign",
      observedRevision: stateA.revision,
    });
    expect(read.isError).toBeFalsy();
    stateA = read.structuredContent!.state;

    // Move to training ground and attack Training Dummy
    for (const exitId of ["town-square", "dungeon-entrance", "training-ground"]) {
      const moved = await alpha.call("move", { exitId, observedRevision: stateA.revision });
      expect(moved.isError).toBeFalsy();
      stateA = moved.structuredContent!.state;
    }
    const dummy = stateA.location.entities.find((e: any) => e.name === "Training Dummy");
    const slash = stateA.self.abilities.find((a: any) => a.ability.name === "Rusty Slash");
    assert.ok(dummy && slash);
    const hit = await alpha.call("use_ability", {
      abilityId: slash.ability.id,
      targetIds: [dummy._id],
      observedRevision: stateA.revision,
    });
    expect(hit.isError).toBeFalsy();
    stateA = hit.structuredContent!.state;
    expect(stateA.messages.some((m: string) => /McpAlpha hit Training Dummy using Rusty Slash/.test(m))).toBe(true);

    // Move to workshop, open crafting anvil, and close it with close_interaction ("exit")
    for (const exitId of ["dungeon-entrance", "town-square", "north-road-1", "workshop"]) {
      const moved = await alpha.call("move", { exitId, observedRevision: stateA.revision });
      expect(moved.isError).toBeFalsy();
      stateA = moved.structuredContent!.state;
    }
    const anvil = stateA.location.entities.find((e: any) => e.name === "Anvil");
    assert.ok(anvil);
    const openAnvil = await alpha.call("start_interaction", { entityId: anvil._id, observedRevision: stateA.revision });
    expect(openAnvil.isError).toBeFalsy();
    stateA = openAnvil.structuredContent!.state;
    expect(stateA.interactions.some((i: any) => i.type === "crafting" && i.entityId === anvil._id)).toBe(true);
    const closedAnvil = await alpha.call("close_interaction", { entityId: anvil._id, observedRevision: stateA.revision });
    expect(closedAnvil.isError).toBeFalsy();
    stateA = closedAnvil.structuredContent!.state;
    expect(stateA.interactions).toHaveLength(0);

    // Equipment round-trip + drop + quick_loot
    const sword = stateA.self.equipment.items[0];
    assert.ok(sword);
    const uneq = await alpha.call("unequip_item", { itemRef: sword.ref, observedRevision: stateA.revision });
    expect(uneq.isError).toBeFalsy();
    stateA = uneq.structuredContent!.state;
    const drop = await alpha.call("drop_item", { itemRef: sword.ref, amount: 1, observedRevision: stateA.revision });
    expect(drop.isError).toBeFalsy();
    stateA = drop.structuredContent!.state;
    const loot = await alpha.call("quick_loot", { observedRevision: stateA.revision });
    expect(loot.isError).toBeFalsy();
    stateA = loot.structuredContent!.state;
    const eq = await alpha.call("equip_item", { itemRef: sword.ref, observedRevision: stateA.revision });
    expect(eq.isError).toBeFalsy();
    stateA = eq.structuredContent!.state;

    // Cross-agent chat works while Beta stays isolated at docks
    const chatted = await alpha.call("chat", { message: "Ping from workshop" });
    expect(chatted.isError).toBeFalsy();
    const obsB = await beta.call("observe");
    expect(obsB.isError).toBeFalsy();
    const stateB = obsB.structuredContent!.state;
    expect(stateB.location.id).toBe("docks");
    expect(stateB.self._id).not.toBe(stateA.self._id);
    expect(stateB.chatMessages.some((m: any) => m.message === "Ping from workshop")).toBe(true);

    // Verify no secrets leaked and resources respond
    const status = await alpha.call("get_status");
    expect(JSON.stringify(status)).not.toContain("alpha-token");
    expect(JSON.stringify(status)).not.toContain("password-alpha");
    const guide = await alpha.request("resources/read", { uri: "rmud3://guide" });
    expect(guide.contents[0].text).toContain("observedRevision");

    // Health endpoint tracks both live sessions
    expect(await fetch(mcp.healthUrl).then(r => r.json())).toEqual({ ok: true, sessions: 2 });
    await beta.close();
    expect(await fetch(mcp.healthUrl).then(r => r.json())).toEqual({ ok: true, sessions: 1 });
  } finally {
    await alpha.close();
    await beta.close();
    await mcp.stop();
  }
});

test("fleet mode dynamically scales isolated agents from a shared secret and X-Agent-Id", async ({ game }) => {
  const secret = "fleet-shared-secret";
  const mcp = await startMcp(game.url, [], {
    RMUD3_MCP_FLEET_SECRET: secret,
    RMUD3_MCP_MAX_AGENTS: "2",
  });
  const r1 = new McpHttpClient(mcp.url, secret, "replica-1");
  const r2 = new McpHttpClient(mcp.url, secret, "replica-2");
  try {
    // Missing or invalid X-Agent-Id is rejected
    const missingId = await fetch(mcp.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(missingId.status).toBe(400);

    await r1.initialize();
    await r2.initialize();

    // Cross-replica session reuse is blocked
    const hijack = await fetch(mcp.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "X-Agent-Id": "replica-2",
        "Content-Type": "application/json",
        "mcp-session-id": r1.sessionId!,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list", params: {} }),
    });
    expect(hijack.status).toBe(403);

    // Third replica exceeds RMUD3_MCP_MAX_AGENTS=2
    const overflow = await fetch(mcp.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "X-Agent-Id": "replica-3",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(overflow.status).toBe(429);

    // Both replicas auto-provision distinct accounts and characters
    const s1 = await r1.call("create_save", { saveName: "R1", difficulty: "Normal" });
    const s2 = await r2.call("create_save", { saveName: "R2", difficulty: "Normal" });
    expect(s1.isError).toBeFalsy();
    expect(s2.isError).toBeFalsy();
    expect(s1.structuredContent!.state.self._id).not.toBe(s2.structuredContent!.state.self._id);
    expect(s1.structuredContent!.state.self.name).not.toBe(s2.structuredContent!.state.self.name);

    // /sdk-credentials auto-provisions the account before returning login details (never the fleet secret)
    const credsUrl = mcp.url.replace(/\/mcp$/, "/sdk-credentials");
    expect((await fetch(credsUrl)).status).toBe(401);
    const creds1 = await fetch(credsUrl, {
      headers: { Authorization: `Bearer ${secret}`, "X-Agent-Id": "replica-1" },
    }).then(r => r.json() as Promise<{ url: string; email: string; password: string }>);
    expect(creds1.url).toBe(game.url);
    expect(creds1.password).not.toBe(secret);
    const sdkClient = createClient({ url: creds1.url });
    try {
      expect(await sdkClient.signIn(creds1.email, creds1.password)).toBeTruthy();
      const saves = await sdkClient.listSaves();
      expect(saves.saves.some(s => s.instance._id === s1.structuredContent!.state.self._id)).toBe(true);
    } finally {
      sdkClient.disconnect();
    }

    // Closing replica-1 frees its slot for replica-3
    await r1.close();
    // Fresh replica calling /sdk-credentials before MCP initialize can sign in immediately
    const freshCreds = await fetch(credsUrl, {
      headers: { Authorization: `Bearer ${secret}`, "X-Agent-Id": "replica-3" },
    }).then(r => r.json() as Promise<{ url: string; email: string; password: string }>);
    const freshClient = createClient({ url: freshCreds.url });
    try {
      expect(await freshClient.signIn(freshCreds.email, freshCreds.password)).toBeTruthy();
    } finally {
      freshClient.disconnect();
    }
    const r3 = new McpHttpClient(mcp.url, secret, "replica-3");
    try {
      await r3.initialize();
      const s3 = await r3.call("create_save", { saveName: "R3", difficulty: "Normal" });
      expect(s3.isError).toBeFalsy();
      expect(await fetch(mcp.healthUrl).then(r => r.json())).toEqual({ ok: true, sessions: 2 });
    } finally {
      await r3.close();
    }
  } finally {
    await r1.close();
    await r2.close();
    await mcp.stop();
  }
});
