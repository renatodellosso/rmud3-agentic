import { commandLifetimeMs, type GameCommandFailure, type GameState } from "@rmud3/sdk";
import type { HostEvent } from "./events.js";

export type ViewOptions = {
  includeMap?: boolean;
  includeVault?: boolean;
  includeLog?: boolean;
};

export type RetryHint =
  | "reconcile_first"
  | "replan_with_new_revision"
  | "wait_and_observe"
  | "backoff"
  | "wait"
  | "observe"
  | "change_action";

export function retryHintFor(code: GameCommandFailure["code"]): RetryHint {
  switch (code) {
    case "OUTCOME_UNKNOWN":
      return "reconcile_first";
    case "STALE_STATE":
    case "EXPIRED":
      return "replan_with_new_revision";
    case "BUSY":
      return "wait_and_observe";
    case "RATE_LIMITED":
      return "backoff";
    case "COOLDOWN":
      return "wait";
    case "DEAD":
      return "observe";
    default:
      return "change_action";
  }
}

// Strip internal fencing tokens (selectionId, guards) that agents do not need,
// and allow trimming large sections (map, vault, message history) to save context.
export function projectView(state: GameState, options: ViewOptions = {}) {
  const {
    includeMap = true,
    includeVault = true,
    includeLog = true,
  } = options;
  const { selectionId: _sel, guards: _guards, map, self, messages, chatMessages, ...rest } = state;
  const { vault, ...selfRest } = self;
  return {
    ...rest,
    turnExpiresInMs: Math.max(0, state.issuedAt + commandLifetimeMs - Date.now()),
    self: {
      ...selfRest,
      ...(includeVault ? { vault } : {}),
    },
    ...(includeMap ? { map } : {}),
    messages: includeLog ? messages : messages.slice(-10),
    chatMessages: includeLog ? chatMessages : chatMessages.slice(-10),
  };
}

function fmtHp(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(1)));
}

function truncateText(text: string, maxLen: number): string {
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

export function summarizeState(state: GameState, events: HostEvent[] = []): string {
  const lines: string[] = [
    `[rev ${state.revision}] ${state.self.name} (Lv ${state.self.level}, XP ${fmtHp(state.self.xp)}/${fmtHp(state.self.nextLevelXp)}, HP ${fmtHp(state.self.health)}/${fmtHp(state.self.maxHealth)}) at ${state.location.name} (roomId="${state.location.id}")`,
  ];
  const exits = state.location.exits.map(e => `${e.name} (exitId="${e.id}")`);
  if (exits.length) lines.push(`Exits: ${exits.join(", ")}`);
  const entities = state.location.entities.map(e => {
    const meta: string[] = [`entityId="${e._id}"`];
    if (e._id === state.self._id) {
      meta.push("self");
    } else if (e.health !== undefined && !e.maxHealth) {
      meta.push("player");
    }
    if (e.health !== undefined) {
      meta.push(e.maxHealth ? `HP ${fmtHp(e.health)}/${fmtHp(e.maxHealth)}` : `HP ${fmtHp(e.health)}`);
    }
    if (e.interactable) meta.push("interactable");
    return `${e.name} (${meta.join(", ")})`;
  });
  if (entities.length) lines.push(`Entities: ${entities.join(", ")}`);
  if (state.self.abilities.length) {
    const abilities = state.self.abilities.map(({ ability, source }, idx) => {
      const cdMs = Math.max(0, source.canActAt - state.serverTime);
      const targets = ability.targetIds.slice(0, 4);
      const more = ability.targetIds.length > targets.length ? `, +${ability.targetIds.length - targets.length}` : "";
      const cd = cdMs > 0 ? `, cd=${Math.ceil(cdMs / 1000)}s` : "";
      return `${ability.name} (abilityId="a${idx}", targets=[${targets.map(id => JSON.stringify(id)).join(", ")}${more}]${cd})`;
    });
    lines.push(`Abilities: ${abilities.join(", ")}`);
  }
  if (state.interactions.length) {
    lines.push(
      `Open interactions: ${state.interactions.map(i => {
        const label = `${i.type}${i.title ? `:${i.title}` : ""} (entityId="${i.entityId}")`;
        if (i.actions?.length) {
          return `${label} actions=[${i.actions.map(a => `actionId="${a.id}" ("${a.text}")`).join(", ")}]`;
        }
        if (i.recipes) {
          const preview = i.recipes.slice(0, 4).map((r, idx) => `${idx}:${r.outputText}${r.hasInput ? "[craftable]" : ""}`).join(", ");
          const more = i.recipes.length > 4 ? `, +${i.recipes.length - 4}` : "";
          return `${label} recipes=${i.recipes.length} [${preview}${more}] (call tool rmud3_craft_or_buy with recipeIndex=0..${Math.max(0, i.recipes.length - 1)})`;
        }
        if (i.inventory) {
          const items = i.inventory.items.slice(0, 6).map(item => `${item.name} x${item.amount} (itemRef="${item.ref}")`).join(", ");
          const more = i.inventory.items.length > 6 ? `, +${i.inventory.items.length - 6}` : "";
          return `${label} items=${i.inventory.items.length}${items ? ` [${items}${more}]` : ""} (call rmud3_transfer_item with insert=false to withdraw, or rmud3_quick_loot)`;
        }
        return label;
      }).join(", ")}`
    );
  }
  const eventLines = events.slice(-3).map(e => {
    if (e.type === "message") return truncateText(e.text, 160);
    if (e.type === "tookDamage") return `Took ${e.amount} damage`;
    return e.type;
  });
  if (eventLines.length) lines.push(`Events: ${eventLines.join(" | ")}`);
  if (state.chatMessages.length) {
    lines.push(`Chat: ${state.chatMessages.slice(-3).map(m => `${m.user}: ${truncateText(m.message, 120)}`).join(" | ")}`);
  }
  return lines.join("\n");
}

export function toolOk(payload: Record<string, unknown>, text?: string) {
  return {
    content: [{ type: "text" as const, text: text ?? JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export function toolErr(payload: {
  code: string;
  message: string;
  retryHint: RetryHint;
  summary?: string;
  remainingMs?: number;
  [key: string]: unknown;
}) {
  const body = { ok: false, ...payload };
  const parts = [`${body.code}: ${body.message} (hint: ${body.retryHint})`];
  if (typeof body.remainingMs === "number") {
    parts.push(`Cooldown remaining: ${body.remainingMs}ms.`);
  }
  if (body.summary) {
    parts.push(`\nCurrent state:\n${body.summary}`);
  }
  return {
    isError: true,
    content: [{ type: "text" as const, text: parts.join(" ") }],
    structuredContent: body,
  };
}
