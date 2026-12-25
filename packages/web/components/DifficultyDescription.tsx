import { Difficulty, difficultyOptions } from "@rmud3/sdk/protocol";

export default function DifficultyDescription({
  difficulty,
}: {
  difficulty: Difficulty;
}) {
  const options = difficultyOptions[difficulty];

  return (
    <div>
      <strong>{options.name}</strong>
      <div>{options.description}</div>
      <div>
        <p>Base Health Multiplier: x{options.baseHealthMultiplier}</p>
        {options.healthBonusFromConstitution && (
          <p>
            Health Bonus per Constitution: {options.healthBonusFromConstitution}
          </p>
        )}
        <p>On Death: {options.inventoryHandlingOnDeath}</p>
      </div>
    </div>
  );
}
