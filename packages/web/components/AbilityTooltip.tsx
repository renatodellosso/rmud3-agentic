import type { AbilityWithSource, PlayerView as CreatureInstance } from "@rmud3/sdk";
import AbilityDescription from "./AbilityDescription";

export default function AbilityTooltip(props: {
  abilityWithSource: AbilityWithSource;
  creature: CreatureInstance;
}) {
  return (
    <div className="tooltip-text w-64 text-white text-left">
      <AbilityDescription {...props} />
    </div>
  );
}
