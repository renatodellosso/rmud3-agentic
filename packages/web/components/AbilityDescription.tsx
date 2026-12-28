import type { AbilityDescriptionView, PlayerView } from "@rmud3/sdk";

export default function AbilityDescription({ abilityWithSource }: {
  abilityWithSource: AbilityDescriptionView;
  creature?: PlayerView;
}) {
  const { ability, source } = abilityWithSource;
  return (
    <div>
      <h2 className="underline">{ability.name}</h2>
      <div>Source: {source.name}</div>
      <div>Cooldown: {ability.cooldown}s</div>
      <div>Target Count: {ability.targetCount}</div>
      <div>Description: {ability.description}</div>
    </div>
  );
}
