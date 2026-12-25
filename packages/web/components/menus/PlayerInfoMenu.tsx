

import type { GameState } from "@rmud3/sdk";

import { difficultyOptions } from "@rmud3/sdk/protocol";
import DifficultyDescription from "../DifficultyDescription";
import StatusEffectList from "../StatusEffectList";

export default function PlayerInfoMenu({
  gameState: { self, guild },
}: {
  gameState: GameState;
}) {
  return (
    <div className="border w-1/5 flex flex-col gap-2">
      <h2 className="text-xl">{self.name}</h2>
      <div className="tooltip">
        Difficulty: {difficultyOptions[self.difficulty].name}
        <div className="tooltip-text w-48">
          <DifficultyDescription difficulty={self.difficulty} />
        </div>
      </div>
      <div>
        HP: {self.health.toFixed()}/{self.maxHealth.toFixed()}
      </div>
      <div>
        Level {self.level} - {Math.round(self.xp).toLocaleString()}/
        {self.nextLevelXp.toLocaleString()} XP
      </div>
      <div>
        <strong>Guild:</strong> {guild ? guild.name : "None"}
      </div>
      <div>
        <strong>Ability Scores:</strong>
        <ul>
          {Object.entries(self.abilityScores).map(([ability, score]) => {
            const val = self.effectiveAbilityScores[ability];

            return (
              <li key={ability}>
                {ability}: {val.toFixed(1)} (
                {self.abilityScores[ability]} base +{" "}
                {(val - self.abilityScores[ability]).toFixed(1)}{" "}
                bonus)
              </li>
            );
          })}
        </ul>
      </div>
      <div>Quests Completed: {self.completedQuests.length}</div>
      <StatusEffectList effects={self.statusEffects} />
    </div>
  );
}
