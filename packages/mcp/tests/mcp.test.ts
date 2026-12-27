import { jest, describe, test, expect } from "@jest/globals";
import { EventEmitter } from "node:events";
import { CommandOutcomeUnknown, type GameClient, type GameState } from "@rmud3/sdk";
import { EventBuffer } from "../src/events.js";
import { projectView, retryHintFor, summarizeState, toolErr } from "../src/format.js";
import { GameHost } from "../src/host.js";
import { createMcpServer } from "../src/server.js";

function makeState(overrides: Partial<GameState> = {}): GameState {
  const now = Date.now();
  return {
    version: 2,
    worldRunId: "run-1",
    selectionId: "secret-selection",
    issuedAt: now,
    guards: { bag: "g1", gear: "g2", loot: "g3", menus: {}, guild: "g4" },
    revision: 1,
    serverTime: now,
    dungeonEpoch: 1,
    self: {
      _id: "p1",
      name: "Agent",
      saveName: "Run1",
      location: "docks",
      difficulty: "Normal" as GameState["self"]["difficulty"],
      health: 100,
      maxHealth: 100,
      level: 1,
      xp: 0,
      nextLevelXp: 100,
      previousLevelXp: 0,
      abilityScoreIncreases: 0,
      abilityScores: { Strength: 10 },
      effectiveAbilityScores: { Strength: 10 },
      completedQuests: [],
      statusEffects: [],
      abilities: [
        {
          ability: { id: "ab1", name: "Slash", description: "Hit", cooldown: 2, targetCount: 1, targetIds: ["t1"] },
          source: { definitionId: "sword", name: "Sword", canActAt: now + 1500, lastActedAt: now },
        },
      ],
      inventory: { items: [], usedWeight: 0, maxWeight: 50, counts: {} },
      equipment: { items: [], capacity: 2 },
      vault: { inventory: { items: [], usedWeight: 0, maxWeight: 100, counts: {} }, level: 1 },
      craftingInventory: { items: [], usedWeight: 0, maxWeight: 50, counts: {} },
      inTown: true,
      reforgeCost: 25,
      currency: "Gold",
    },
    progress: { _id: "prog-1", playerInstanceId: "p1" },
    location: {
      id: "docks",
      name: "Docks",
      description: "Rickety dock.",
      entities: [],
      exits: [{ id: "town-square", name: "Town Square" }],
    },
    interactions: [],
    map: { locations: [], visited: { docks: true }, exits: {}, depths: {}, directions: {} },
    messages: ["Welcome"],
    chatMessages: [{ user: "Alice", message: "Hi" }],
    minutesTillDungeonRegeneration: 29,
    ...overrides,
  };
}

class MockClient extends EventEmitter {
  connected = true;
  state?: GameState;
  private rev = 0;
  worldRunId = "run-1";
  submit = jest.fn<GameClient["submit"]>();
  command = jest.fn<GameClient["command"]>();
  outcome = jest.fn<GameClient["outcome"]>();
  listSaves = jest.fn<GameClient["listSaves"]>().mockResolvedValue({
    saves: [],
    discordLinkCode: "",
    linkedDiscordAccount: false,
  });
  selectSave = jest.fn<GameClient["selectSave"]>();
  createSave = jest.fn<GameClient["createSave"]>();
  deleteSave = jest.fn<GameClient["deleteSave"]>();
  setPrimarySave = jest.fn<GameClient["setPrimarySave"]>();
  signIn = jest.fn<GameClient["signIn"]>().mockResolvedValue("secret-session-token");
  resume = jest.fn<GameClient["resume"]>().mockResolvedValue(true);
  connect = jest.fn(() => { this.connected = true; this.emit("connect"); });
  disconnect = jest.fn(() => { this.connected = false; this.emit("disconnect"); });

  observe = jest.fn(async () => {
    const next = makeState({ revision: ++this.rev, worldRunId: this.worldRunId });
    this.state = next;
    this.emit("snapshot", next);
    return next;
  });

  prepare = jest.fn((state: GameState, event: string, ...args: unknown[]) => ({
    commandId: `${state.issuedAt + 15000}:0123456789abcdef0123456789abcdef`,
    expiresAt: state.issuedAt + 15000,
    worldRunId: state.worldRunId,
    selectionId: state.selectionId,
    observedRevision: state.revision,
    origin: state.location.id,
    dungeonEpoch: state.dungeonEpoch,
    guard: "",
    intent: { event, args },
  }));

  override on(event: string, listener: (...args: any[]) => void) {
    super.on(event, listener);
    return (() => { super.off(event, listener); }) as any;
  }
}

describe("EventBuffer", () => {
  test("drains only unseen events and enforces capacity", () => {
    const buf = new EventBuffer(2);
    buf.push({ type: "message", text: "a", at: 1 });
    buf.push({ type: "message", text: "b", at: 2 });
    buf.push({ type: "tookDamage", amount: 5, at: 3 });
    expect(buf.drain().map(e => e.type)).toEqual(["message", "tookDamage"]);
    expect(buf.drain()).toEqual([]);
    expect(buf.recent(1)).toHaveLength(1);
  });
});

describe("format helpers", () => {
  test("projectView strips internal fencing tokens and trims optional sections", () => {
    const state = makeState({ messages: Array.from({ length: 15 }, (_, i) => `m${i}`) });
    const trimmed = projectView(state, { includeMap: false, includeVault: false, includeLog: false });
    expect(trimmed).not.toHaveProperty("selectionId");
    expect(trimmed).not.toHaveProperty("guards");
    expect(trimmed).not.toHaveProperty("map");
    expect(trimmed.self).not.toHaveProperty("vault");
    expect(trimmed.messages).toHaveLength(10);
    expect(trimmed.turnExpiresInMs).toBeGreaterThanOrEqual(0);
  });

  test("retryHintFor maps failure codes deterministically", () => {
    expect(retryHintFor("OUTCOME_UNKNOWN")).toBe("reconcile_first");
    expect(retryHintFor("STALE_STATE")).toBe("replan_with_new_revision");
    expect(retryHintFor("EXPIRED")).toBe("replan_with_new_revision");
    expect(retryHintFor("COOLDOWN")).toBe("wait");
    expect(retryHintFor("RATE_LIMITED")).toBe("backoff");
  });

  test("summarizeState and toolErr surface explicit IDs and refreshed state text", () => {
    const state = makeState({
      location: {
        id: "docks",
        name: "Docks",
        description: "Rickety dock.",
        entities: [
          { _id: "6b2e0001", definitionId: "signPost", name: "Sign Post", interactable: true },
          { _id: "p1", definitionId: "player", name: "Agent", interactable: false, health: 6.800000000000004, maxHealth: 0 },
          { _id: "p2", definitionId: "player", name: "Other", interactable: false, health: 30, maxHealth: 0 },
        ],
        exits: [{ id: "town-square", name: "Town Square" }],
      },
      interactions: [{
        entityId: "6b2e0001",
        type: "logOnly",
        actions: [{ id: "readSign", text: "Read Sign" }],
      }],
      chatMessages: [
        { user: "U1", message: "one" },
        { user: "U2", message: "two" },
        { user: "U3", message: "three" },
        { user: "Alice", message: "Hi" },
      ],
      self: {
        ...makeState().self,
        xp: 16.692307692307693,
        health: 6.800000000000004,
        maxHealth: 40,
        abilities: [{
          ability: {
            id: '["Rusty Slash","Rusty Sword","rustySword","abc"]',
            name: "Rusty Slash",
            description: "Hit",
            cooldown: 2,
            targetCount: 1,
            targetIds: ["t1"],
          },
          source: { definitionId: "rustySword", name: "Rusty Sword", canActAt: 0, lastActedAt: 0 },
        }],
      },
    });
    const summary = summarizeState(state);
    expect(summary).toContain("Lv 1, XP 16.7/100, HP 6.8/40");
    expect(summary).toContain('entityId="p1", self, HP 6.8');
    expect(summary).toContain('entityId="p2", player, HP 30');
    expect(summary).toContain('exitId="town-square"');
    expect(summary).toContain('entityId="6b2e0001"');
    expect(summary).toContain('actionId="readSign" ("Read Sign")');
    expect(summary).toContain('abilityId="a0"');
    expect(summary).toContain('targets=["t1"]');
    expect(summary).toContain("Chat: U2: two | U3: three | Alice: Hi");
    expect(summary).not.toContain("U1: one");

    const err = toolErr({
      code: "STALE_STATE",
      message: "Expected revision 2, received 1.",
      retryHint: "replan_with_new_revision",
      summary,
      remainingMs: 1200,
    });
    expect(err.content[0].text).toContain("Cooldown remaining: 1200ms.");
    expect(err.content[0].text).toContain("Current state:");
    expect(err.content[0].text).toContain('entityId="6b2e0001"');
  });
});

describe("GameHost", () => {
  test("fences stale revisions, drains ephemeral events, and auto-observes after success", async () => {
    const client = new MockClient();
    client.submit.mockResolvedValue({ success: true });
    const host = new GameHost({ url: "http://127.0.0.1:0", client: client as unknown as GameClient });
    try {
      const obs = await host.observe();
      expect(obs.state.revision).toBe(1);
      client.emit("addMessage", "Entered Docks");
      client.emit("tookDamage", 4);
      const stale = await host.act(999, "move", "town-square");
      expect(stale.ok).toBe(false);
      if (!stale.ok) {
        expect(stale.code).toBe("STALE_STATE");
        expect(stale.retryHint).toBe("replan_with_new_revision");
      }
      expect(client.submit).not.toHaveBeenCalled();

      const ok = await host.act(stale.state!.revision, "move", "town-square");
      expect(ok.ok).toBe(true);
      expect(client.submit).toHaveBeenCalledTimes(1);
      expect(ok.state!.revision).toBeGreaterThan(stale.state!.revision);
      expect(stale.events.some(e => e.type === "tookDamage")).toBe(true);
    } finally {
      host.dispose();
    }
  });

  test("reports remaining cooldown ms and blocks actions until OUTCOME_UNKNOWN is reconciled", async () => {
    const client = new MockClient();
    const host = new GameHost({ url: "http://127.0.0.1:0", client: client as unknown as GameClient });
    try {
      const first = await host.observe();
      client.submit.mockResolvedValueOnce({ success: false, code: "COOLDOWN", message: "Cooling down" });
      const cd = await host.act(first.state.revision, "activateAbility", "ab1", ["t1"]);
      expect(cd.ok).toBe(false);
      if (!cd.ok) {
        expect(cd.retryHint).toBe("wait");
        expect(cd.remainingMs).toBeGreaterThan(0);
      }

      client.submit.mockRejectedValueOnce(new CommandOutcomeUnknown("move", { worldRunId: "run-1", commandId: "c1" }));
      const lost = await host.act(cd.state!.revision, "move", "town-square");
      expect(lost.ok).toBe(false);
      if (!lost.ok) expect(lost.retryHint).toBe("reconcile_first");

      const blocked = await host.act(cd.state!.revision, "move", "town-square");
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) expect(blocked.code).toBe("OUTCOME_UNKNOWN");

      client.outcome.mockResolvedValueOnce({ status: "applied", result: { success: true } });
      const rec = await host.reconcile();
      expect(rec.status).toBe("applied");
      expect(host.getStatus().isUncertain).toBe(false);

      client.submit.mockResolvedValueOnce({ success: true });
      const after = await host.act(rec.state!.revision, "move", "town-square");
      expect(after.ok).toBe(true);
    } finally {
      host.dispose();
    }
  });

  test("clears uncertainty when worldRunId changes after server restart", async () => {
    const client = new MockClient();
    const host = new GameHost({ url: "http://127.0.0.1:0", client: client as unknown as GameClient });
    try {
      const obs = await host.observe();
      client.submit.mockRejectedValueOnce(new CommandOutcomeUnknown("move", { worldRunId: "run-1", commandId: "c1" }));
      await host.act(obs.state.revision, "move", "town-square");
      expect(host.getStatus().isUncertain).toBe(true);

      client.worldRunId = "run-2";
      client.outcome.mockResolvedValueOnce({ status: "unknown" });
      const rec = await host.reconcile();
      expect(rec.status).toBe("unknown");
      expect(host.getStatus().isUncertain).toBe(false);
    } finally {
      host.dispose();
    }
  });

  test("chat runs independently of gameplay uncertainty and never leaks session token", async () => {
    const client = new MockClient();
    client.command.mockResolvedValue({ success: true });
    const host = new GameHost({
      url: "http://127.0.0.1:0",
      credentials: { email: "a@b.com", password: "pw" },
      client: client as unknown as GameClient,
    });
    try {
      const res = await host.chat("hello");
      expect(res.ok).toBe(true);
      expect(JSON.stringify(host.getStatus())).not.toContain("secret-session-token");
    } finally {
      host.dispose();
    }
  });

  test("re-authenticates and re-selects save after a session takeover disconnect", async () => {
    const client = new MockClient();
    client.selectSave.mockImplementation(async () => makeState({ revision: 1 }));
    const host = new GameHost({
      url: "http://127.0.0.1:0",
      credentials: { email: "a@b.com", password: "pw" },
      saveId: "prog-1",
      client: client as unknown as GameClient,
    });
    try {
      await host.observe();
      expect(client.signIn).toHaveBeenCalledTimes(1);
      expect(client.selectSave).toHaveBeenCalledTimes(1);

      // Simulate an SDK bot kicking the MCP session off the character.
      client.emit("disconnect");
      await host.observe();
      expect(client.signIn).toHaveBeenCalledTimes(2);
      expect(client.selectSave).toHaveBeenCalledTimes(2);
      expect(client.selectSave).toHaveBeenLastCalledWith("prog-1");
    } finally {
      host.dispose();
    }
  });

  test("auto-selects an existing save when no saveId is configured", async () => {
    const client = new MockClient();
    client.listSaves.mockResolvedValueOnce({
      saves: [
        { instance: { _id: "i1", name: "Agent", saveName: "First", difficulty: "Normal" as GameState["self"]["difficulty"] }, progress: { _id: "prog-1" } },
        { instance: { _id: "i2", name: "Agent", saveName: "Primary", difficulty: "Normal" as GameState["self"]["difficulty"] }, progress: { _id: "prog-2" } },
      ],
      primarySaveId: "i2",
      discordLinkCode: "",
      linkedDiscordAccount: false,
    });
    client.selectSave.mockResolvedValueOnce(makeState({ revision: 1 }));
    const host = new GameHost({
      url: "http://127.0.0.1:0",
      credentials: { email: "a@b.com", password: "pw" },
      client: client as unknown as GameClient,
    });
    try {
      await host.observe();
      expect(client.selectSave).toHaveBeenCalledWith("prog-2");
    } finally {
      host.dispose();
    }
  });

  test("rebinds an expired turn only when decision context is unchanged", async () => {
    const client = new MockClient();
    const expiredAt = Date.now() - 20_000;
    let rev = 0;
    let locationId = "docks";
    client.observe.mockImplementation(async () => {
      rev++;
      const next = makeState({
        revision: rev,
        issuedAt: rev === 1 || rev === 4 ? expiredAt : Date.now(),
        location: {
          id: locationId,
          name: locationId,
          description: "",
          entities: [],
          exits: locationId === "docks" ? [{ id: "town-square", name: "Town Square" }] : [],
        },
      });
      client.state = next;
      client.emit("snapshot", next);
      return next;
    });
    client.submit.mockResolvedValue({ success: true });
    const host = new GameHost({ url: "http://127.0.0.1:0", client: client as unknown as GameClient });
    try {
      // Unchanged world -> silently rebinds from rev 1 to fresh rev 2 and succeeds.
      const obs1 = await host.observe();
      const ok = await host.act(obs1.state.revision, "move", "town-square");
      expect(ok.ok).toBe(true);
      expect(client.submit).toHaveBeenCalledTimes(1);
      expect(client.submit.mock.calls[0][0].observedRevision).toBe(2);

      // Changed world (location moved while thinking) -> rejects with STALE_STATE instead of submitting.
      const obs2 = await host.observe();
      locationId = "tavern";
      const stale = await host.act(obs2.state.revision, "move", "town-square");
      expect(stale.ok).toBe(false);
      if (!stale.ok) expect(stale.code).toBe("STALE_STATE");
      expect(client.submit).toHaveBeenCalledTimes(1);
    } finally {
      host.dispose();
    }
  });

  test("notes immediately completed one-shot interactions even when another menu is open", async () => {
    const client = new MockClient();
    client.observe.mockImplementation(async () => {
      const next = makeState({
        revision: (client.state?.revision ?? 0) + 1,
        interactions: [
          { entityId: "mystic-1", type: "logOnly", actions: [{ id: "leave", text: "Goodbye" }] },
        ],
      });
      client.state = next;
      client.emit("snapshot", next);
      return next;
    });
    client.submit
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, code: "NOT_OPEN", message: "Open the interaction first." });
    const host = new GameHost({ url: "http://127.0.0.1:0", client: client as unknown as GameClient });
    try {
      const obs = await host.observe();
      const started = await host.act(obs.state.revision, "startInteraction", "board-1");
      expect(started.ok).toBe(true);
      if (started.ok) {
        expect(started.summary).toContain("completed and closed immediately");
      }

      const nextRev = host.getStatus().turnRevision!;
      const failed = await host.act(nextRev, "interact", "board-1", "acceptQuest");
      expect(failed.ok).toBe(false);
      if (!failed.ok) {
        expect(failed.code).toBe("NOT_OPEN");
        expect(failed.message).toContain("No interaction menu is open for that entity");
      }
    } finally {
      host.dispose();
    }
  });

  test("resolves ability aliases, bracketless IDs, and unique names, and rejects choose_interaction_action on crafting menus", async () => {
    const client = new MockClient();
    const realId = '["Rusty Slash","Rusty Sword","rustySword","abc"]';
    client.observe.mockImplementation(async () => {
      const next = makeState({
        revision: (client.state?.revision ?? 0) + 1,
        interactions: [
          { entityId: "anvil-1", type: "crafting", recipes: [{ input: {}, output: [], ingredients: [], inputText: "1x Iron", outputText: "Sword", hasInput: true, hasRoomForOutput: true }] },
          { entityId: "corpse-1", type: "container", inventory: { items: [{ ref: "ref-slime-1", name: "Slime", amount: 2 } as any], usedWeight: 1, counts: {} } },
        ],
        self: {
          ...makeState().self,
          abilities: [{
            ability: {
              id: realId,
              name: "Rusty Slash",
              description: "Hit",
              cooldown: 1,
              targetCount: 1,
              targetIds: ["slime-1"],
            },
            source: { definitionId: "rustySword", name: "Rusty Sword", canActAt: 0, lastActedAt: 0 },
          }],
        },
      });
      client.state = next;
      client.emit("snapshot", next);
      return next;
    });
    client.submit.mockResolvedValue({ success: true });
    const host = new GameHost({ url: "http://127.0.0.1:0", client: client as unknown as GameClient });
    try {
      const obs1 = await host.observe();
      expect(obs1.summary).toContain("call tool rmud3_craft_or_buy with recipeIndex=0..0");
      expect(obs1.summary).toContain("0:Sword[craftable]");
      expect(obs1.summary).toContain('Slime x2 (itemRef="ref-slime-1")');

      const badCraft = await host.act(obs1.state.revision, "interact", "anvil-1", "craft_or_buy");
      expect(badCraft.ok).toBe(false);
      if (!badCraft.ok) {
        expect(badCraft.code).toBe("INVALID_ACTION");
        expect(badCraft.message).toContain("rmud3_craft_or_buy");
      }

      // Alias "a0", bracketless JSON, and unique name all resolve to realId.
      for (const candidate of ["a0", realId.slice(1, -1), "rusty slash"]) {
        const rev = host.getStatus().turnRevision!;
        const res = await host.act(rev, "activateAbility", candidate, ["slime-1"]);
        expect(res.ok).toBe(true);
        const lastCall = client.submit.mock.calls[client.submit.mock.calls.length - 1][0];
        expect(lastCall.intent.args[0]).toBe(realId);
      }
    } finally {
      host.dispose();
    }
  });
});

describe("MCP tool gating", () => {
  test("account tools are hidden unless explicitly enabled", () => {
    const client = new MockClient();
    const safeHost = new GameHost({ url: "http://127.0.0.1:0", client: client as unknown as GameClient });
    const safeServer = createMcpServer(safeHost) as unknown as { _registeredTools: Record<string, unknown> };
    expect(safeServer._registeredTools).toHaveProperty("observe");
    expect(safeServer._registeredTools).toHaveProperty("move");
    expect(safeServer._registeredTools).toHaveProperty("transfer_item");
    expect(safeServer._registeredTools).not.toHaveProperty("delete_save");
    expect(safeServer._registeredTools).not.toHaveProperty("set_primary_save");

    const adminHost = new GameHost({
      url: "http://127.0.0.1:0",
      allowAccountTools: true,
      client: client as unknown as GameClient,
    });
    const adminServer = createMcpServer(adminHost) as unknown as { _registeredTools: Record<string, unknown> };
    expect(adminServer._registeredTools).toHaveProperty("delete_save");
    expect(adminServer._registeredTools).toHaveProperty("set_primary_save");

    safeHost.dispose();
    adminHost.dispose();
  });
});
