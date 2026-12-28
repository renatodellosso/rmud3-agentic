import type { ItemTooltipView, PlayerView } from "@rmud3/sdk";
import AbilityDescription from "./AbilityDescription";

export default function ItemTooltip({
  item,
  creature,
  side,
}: {
  item: ItemTooltipView;
  creature?: PlayerView;
  side?: "left" | "right";
}) {
  side ??= "left"; // Default to left if side is not provided

  const { weight, value, abilities, equipment } = item;

  return (
    <span
      className={`tooltip-text ${
        side === "right" && "tooltip-text-right"
      } flex-col w-64 text-white`}
    >
      <h1 className="text-lg">
        {item.name} x{item.amount}
      </h1>
      {item.tags.length ? <div>Tags: {item.tags.join(", ")}</div> : <></>}
      <div>
        {(item.amount * weight).toFixed(1)} kg total, {weight.toFixed(1)} kg
        each
      </div>
      <div>
        Worth {item.amount * value} {item.currency}{" "}
        total, {value} {item.currency} each
      </div>
      <div>{item.description}</div>
      {equipment && (
        <EquipmentDescription equipment={item} creature={creature} />
      )}
      {abilities.length > 0 ? (
          <div>
            <strong>Abilities</strong>
            {abilities.map((ability, index) => (
              <AbilityDescription
                key={index}
                abilityWithSource={ability}
                creature={creature}
              />
            ))}
          </div>
      ) : (
        <></>
      )}
    </span>
  );
}

function EquipmentDescription({
  equipment,
  creature,
}: {
  equipment: ItemTooltipView;
  creature?: PlayerView;
}) {
  const { bonuses: abilityScores, resistances } = equipment;

  return (
    <div>
      <div>
        Slot:{" "}
        {equipment.slot
          ? `${equipment.slot} (Can equip up to ${
              equipment.slotCapacity
            })`
          : "None"}
      </div>
      {abilityScores.length > 0 ? (
        <div>
          <strong>Ability Scores</strong>
          <ul>
            {abilityScores.map(({ score, value }) => (
              <li key={score}>
                {score}: {value >= 0 ? "+" : "-"}
                {value}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div>No ability scores</div>
      )}
      {resistances.length > 0 ? (
        <div>
          <div>
            <strong>Resistances</strong> (type: reduction)
          </div>
          <ul>
            {resistances.map((resistance) => (
              <li key={resistance.type}>
                {resistance.type === "*" ? "All" : resistance.type}:{" "}
                {resistance.amount}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div>No resistances</div>
      )}
      {equipment.reforge ? (
        <div>
          <strong>Reforge</strong>: {equipment.reforge.name}
          <div>{equipment.reforge.description}</div>
        </div>
      ) : (
        <></>
      )}
    </div>
  );
}
