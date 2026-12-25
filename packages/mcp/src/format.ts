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

export function summarizeState(state: GameState, events: HostEvent[] = []): string {
  const lines: string[] = [
    `[rev ${state.revision}] ${state.self.name} (Lv ${state.self.level}, HP ${state.self.health}/${state.self.maxHealth}) at ${state.location.name} (roomId="${state.location.id}")`,
  ];
  const exits = state.location.exits.map(e => `${e.name} (exitId="${e.id}")`);
  if (exits.length) lines.push(`Exits: ${exits.join(", ")}`);
  const entities = state.location.entities.map(e => {
    const meta: string[] = [`entityId="${e._id}"`];
    if (e.health !== undefined) {
      meta.push(e.maxHealth ? `HP ${e.health}/${e.maxHealth}` : `HP ${e.health}`);
    }
    if (e.interactable) meta.push("interactable");
    return `${e.name} (${meta.join(", ")})`;
  });
  if (entities.length) lines.push(`Entities: ${entities.join(", ")}`);
  if (state.self.abilities.length) {
    const abilities = state.self.abilities.map(({ ability, source }) => {
      const cdMs = Math.max(0, source.canActAt - state.serverTime);
      const targets = ability.targetIds.slice(0, 6);
      const more = ability.targetIds.length > targets.length ? `, +${ability.targetIds.length - targets.length}` : "";
      const cd = cdMs > 0 ? `, cd=${Math.ceil(cdMs / 1000)}s` : "";
      return `${ability.name} (abilityId=${JSON.stringify(ability.id)}, targets=[${targets.map(id => JSON.stringify(id)).join(", ")}${more}]${cd})`;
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
        if (i.recipes) return `${label} recipes=${i.recipes.length} (use craft_or_buy with recipeIndex 0..${Math.max(0, i.recipes.length - 1)})`;
        if (i.inventory) return `${label} items=${i.inventory.items.length} (use transfer_item)`;
        return label;
      }).join(", ")}`
    );
  }
  const eventLines = events.slice(-5).map(e => {
    if (e.type === "message") return e.text;
    if (e.type === "tookDamage") return `Took ${e.amount} damage`;
    return e.type;
  });
  if (eventLines.length) lines.push(`Events: ${eventLines.join(" | ")}`);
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
