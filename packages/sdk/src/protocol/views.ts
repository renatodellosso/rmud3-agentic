export enum Difficulty {
  Normal = "Normal",
  Hard = "Hard",
  VeryHard = "VeryHard",
  Insane = "Insane",
}



export enum InventoryHandlingOnDeath {
  KeepItems = "Keep Items",
  DropItems = "Drop Items",
  DestroyItems = "Destroy Items",
}

type DifficultyOptions = {
  name: string;
  description: string;
  baseHealthMultiplier: number;
  healthBonusFromConstitution: number;
  inventoryHandlingOnDeath: InventoryHandlingOnDeath;
};

export const difficultyOptions: Record<Difficulty, DifficultyOptions> = {
  [Difficulty.Normal]: {
    name: "Adventurer",
    description: "The standard experience.",
    baseHealthMultiplier: 1,
    healthBonusFromConstitution: 5,
    inventoryHandlingOnDeath: InventoryHandlingOnDeath.KeepItems,
  },
  [Difficulty.Hard]: {
    name: "Veteran",
    description: "A more challenging experience for experienced players.",
    baseHealthMultiplier: 0.75,
    healthBonusFromConstitution: 4,
    inventoryHandlingOnDeath: InventoryHandlingOnDeath.KeepItems,
  },
  [Difficulty.VeryHard]: {
    name: "Hero",
    description: "A challenging experience for seasoned players.",
    baseHealthMultiplier: 0.75,
    healthBonusFromConstitution: 4,
    inventoryHandlingOnDeath: InventoryHandlingOnDeath.DropItems,
  },
  [Difficulty.Insane]: {
    name: "Legend",
    description: "A brutal experience for the most masterful players.",
    baseHealthMultiplier: 0.5,
    healthBonusFromConstitution: 2,
    inventoryHandlingOnDeath: InventoryHandlingOnDeath.DestroyItems,
  },
};

export interface PlayerSave {
  instance: { _id: string; name: string; saveName: string; difficulty: Difficulty };
  progress: { _id: string };
}
export type ItemReference = { ref: string };
export type Transfer = { item: ItemReference; amount: number; insert: boolean };

export interface Ability {
  id: string;
  name: string;
  description: string;
  cooldown: number;
  targetCount: number;
  targetIds: string[];
}
export interface AbilitySource {
  definitionId: string;
  name: string;
  amount?: number;
  canActAt: number;
  lastActedAt: number;
}
export type AbilityWithSource = { ability: Ability; source: AbilitySource };
export type AbilityDescriptionView = {
  ability: Pick<Ability, "name" | "description" | "cooldown" | "targetCount">;
  source: Pick<AbilitySource, "name">;
};
export type ItemTooltipView = {
  amount: number;
  name: string;
  description: string;
  tags: string[];
  weight: number;
  value: number;
  currency: string;
  equipment: boolean;
  slot?: string;
  slotCapacity?: number;
  bonuses: { score: string; value: number }[];
  resistances: { type: string; amount: number }[];
  abilities: AbilityDescriptionView[];
  reforge?: { name: string; description: string };
};
export type ItemView = ItemReference & ItemTooltipView & {
  canActAt: number;
  definitionId: string;
  canEquip: boolean;
  abilities: AbilityWithSource[];
  count: number;
};
export interface Inventory {
  items: ItemView[];
  usedWeight: number;
  maxWeight?: number;
  counts: Record<string, number>;
}
export interface Recipe {
  input: Record<string, number>;
  ingredients: ItemView[];
  output: ItemView[];
  inputText: string;
  outputText: string;
  hasInput: boolean;
  hasRoomForOutput: boolean;
}
export interface Interaction {
  entityId: string;
  type: "logOnly" | "crafting" | "container" | "reforge";
  actions?: { id: string; text: string }[];
  title?: string;
  recipes?: Recipe[];
  inventory?: Inventory;
}
export type Entity = {
  _id: string;
  definitionId: string;
  name: string;
  interactable: boolean;
  health?: number;
  maxHealth?: number;
};
export type ExitData = { id: string; name: string };
export type Location = ExitData & { description: string; entities: Entity[]; exits: ExitData[] };
export type Targetable = Entity | Location;
export type Direction = [number, number, number];
export interface LocationMap {
  locations: (string | null)[][][];
  visited: Partial<Record<string, boolean>>;
  exits: Record<string, Direction[]>;
  depths: Record<string, number>;
  directions: Record<string, Direction | undefined>;
}
export type StatusEffect = { name: string; description: string; strength: number; expiresAt: number };
export interface PlayerView {
  saveName: string;
  _id: string;
  name: string;
  location: string;
  difficulty: Difficulty;
  health: number;
  maxHealth: number;
  level: number;
  xp: number;
  nextLevelXp: number;
  previousLevelXp: number;
  abilityScoreIncreases: number;
  abilityScores: Record<string, number>;
  effectiveAbilityScores: Record<string, number>;
  completedQuests: string[];
  statusEffects: StatusEffect[];
  abilities: AbilityWithSource[];
  inventory: Inventory;
  equipment: { items: ItemView[]; capacity: number };
  vault: { inventory: Inventory; level: number };
  craftingInventory: Inventory;
  pinnedRecipe?: Recipe;
  inTown: boolean;
  reforgeCost: number;
  currency: string;
}
export interface GuildMember {
  _id: string; name: string; level: number; isOnline: boolean; isOwner: boolean;
}
export interface ClientGuild {
  _id: string;
  name: string;
  owner?: string;
  level: number;
  xp: number;
  nextLevelXp: number;
  memberInstances: GuildMember[];
  perks: {
    baseAbilityScoreBonusMultiplier: number;
    xpGainBonusMultiplier: number;
    shopDiscount: number;
    guildStorageCapacity: number;
  };
}
export interface GameState {
  version: 2;
  worldRunId: string;
  selectionId: string;
  issuedAt: number;
  guards: {
    bag: string;
    gear: string;
    loot: string;
    menus: Record<string, string>;
    guild: string;
  };
  revision: number;
  serverTime: number;
  dungeonEpoch: number;
  self: PlayerView;
  progress: { _id: string; playerInstanceId: string };
  location: Location;
  interactions: Interaction[];
  map: LocationMap;
  guild?: ClientGuild;
  messages: string[];
  chatMessages: { user: string; message: string }[];
  minutesTillDungeonRegeneration: number;
}

export interface DungeonPreview {
  floors: { definition: { name: string }; depth: number; roomCount: number }[];
  locations: ({
    name: string;
    color: string;
    population: number;
    exits: { depth: number; coords: [number, number] }[];
  } | null)[][][];
}

export interface ServerStatus {
  messages: string[];
  chat: { user: string; message: string }[];
  players: {
    id: string;
    name: string;
    level: number;
    xp: number;
    health: number;
    maxHealth: number;
    abilityScores: Record<string, number>;
    effectiveAbilityScores: Record<string, number>;
    online: boolean;
    guildId?: string;
    equipment: ItemTooltipView[];
    inventory: ItemTooltipView[];
  }[];
  guilds: {
    id: string;
    name: string;
    level: number;
    xp: number;
    owner?: string;
    members: string[];
  }[];
}
