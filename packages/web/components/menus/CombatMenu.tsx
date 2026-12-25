import type { GameState, Location, Targetable, Ability, AbilitySource, AbilityWithSource } from "@rmud3/sdk";
import { CSSProperties, useEffect, useState } from "react";
import { useGameCommand } from "lib/socket";
import AbilityTooltip from "../AbilityTooltip";
import StatusEffectList from "../StatusEffectList";
import useKeybind from "lib/hooks/useKeybind";

function getTargetId(target: Targetable) {
  return "_id" in target ? target._id : target.id;
}

function TargetEntry({
  target,
  toggleTarget,
  selectedAbility,
  gameState,
  targets,
  targetCount,
  canAct,
}: {
  target: Targetable;
  toggleTarget: (target: Targetable) => void;
  selectedAbility: AbilityWithSource | undefined;
  gameState: GameState;
  targets: Targetable[];
  targetCount: number;
  canAct: boolean;
}) {
  const isCreature = "health" in target && target.health != null && target.maxHealth != null;

  const style: CSSProperties = isCreature
    ? {
        borderImageSource: `linear-gradient(to right, red, red ${
          (target.health! / target.maxHealth!) * 100
        }%, white 1rem, white 100%)`,
        borderImageSlice: 1,
      }
    : {};

  return (
    <button
      key={"_id" in target ? target._id.toString() : target.id}
      onClick={() => toggleTarget(target)}
      className={`w-full px-1 ${
        targets.map(getTargetId).includes(getTargetId(target)) &&
        "bg-red-500 animate-pulse"
      } ${targets.length === targetCount - 1 && "animate-shake-on-hover"}`}
      disabled={
        !selectedAbility ||
        !selectedAbility.ability.targetIds.includes(getTargetId(target)) ||
        !canAct
      }
      style={style}
    >
      {target.name}{" "}
      {isCreature && (
        <>
          (
          {target.health! > 0 && target.health! < 1
            ? "1"
            : target.health!.toFixed()}
          /{target.maxHealth!.toFixed()})
        </>
      )}
    </button>
  );
}

export default function CombatMenu({ gameState }: { gameState: GameState }) {
  const sendGameCommand = useGameCommand();
  const [targets, setTargets] = useState<Targetable[]>([]);
  const [selectedAbility, setSelectedAbility] = useState<AbilityWithSource>();
  const [targetCount, setTargetCount] = useState<number>(1);
  const [canAct, setCanAct] = useState<boolean>(true);

  const [cooldownRemaining, setCooldownRemaining] = useState<number>(0);

  function toggleTarget(target: Targetable) {
    const newTargets = targets.includes(target)
      ? targets.filter((t) => t !== target)
      : [...targets, target];

    if (newTargets.length !== targetCount) {
      setTargets(newTargets);
      return;
    }

    activateAbility(newTargets);
    setTargets([]);
  }

  function selectAbility(ability: Ability, source: AbilitySource) {
    setSelectedAbility({
      ability,
      source,
    });

    setTargets((prev) =>
      prev.filter((t) =>
        ability.targetIds.includes(getTargetId(t))
      )
    );

    setTargetCount(
      ability.targetCount
    );
  }

  function activateAbility(targets: Targetable[]) {
    console.log("Activating ability:", selectedAbility?.ability.name);
    if (!selectedAbility) {
      console.warn("No ability selected for activation.");
      return;
    }

    if (targets.length !== targetCount) {
      console.warn(
        `Cannot activate ${selectedAbility.ability.name}: expected ${targetCount} targets, but got ${targets.length}`
      );
      return;
    }

    const { ability, source } = selectedAbility;
    console.log(
      `Activating ability ${ability.name} on targets: ${targets
        .map((t) => t.name)
        .join(", ")}`
    );

    sendGameCommand(
      "activateAbility",
      ability.id,
      targets.map(getTargetId)
    );
  }

  const originalAbility = gameState.self
    .abilities
    .find(
      (a) =>
        a.ability.id === selectedAbility?.ability.id
    );

  useEffect(() => {
    const interval = setInterval(() => {
      if (originalAbility) setSelectedAbility(originalAbility);

      if (originalAbility?.source) {
        setCanAct(originalAbility.source.canActAt <= Date.now());

        setCooldownRemaining(
          Math.max(
            0,
            originalAbility.source.canActAt - Date.now()
          ) / 1000
        );
      }
    }, 25);

    return () => clearInterval(interval);
  }, [originalAbility?.source.canActAt, originalAbility?.ability.name]);

  // This renders the menu periodically so that cooldown bars are smooth
  const [render, setRender] = useState(0);
  useEffect(() => {
    const interval = setInterval(() => {
      setRender((prev) => prev + 1);
    }, 25);

    return () => clearInterval(interval);
  }, []);

  function quickLoot() {
    sendGameCommand("quickLoot");
  }

  const abilities = gameState.self.abilities;

  useKeybind("t", quickLoot);
  useKeybind(
    (e) => !isNaN(Number(e.key)),
    (e) => {
      let index = Number(e.key) - 1;

      if (index == -1) index = 9;

      if (index < 0 || index >= abilities.length) {
        console.warn(`Invalid ability index: ${index}`);
        return;
      }

      selectAbility(abilities[index].ability, abilities[index].source);
    }
  );

  return (
    <div className="border w-1/6 flex flex-col gap-2 overflow-y-scroll overflow-x-hidden">
      <h2 className="text-xl">Combat</h2>
      <div>
        Can act{" "}
        {cooldownRemaining > 0
          ? `in ${cooldownRemaining.toFixed(1)} seconds`
          : "now!"}
      </div>
      <div>
        <strong>Abilities</strong>
        <div className="flex flex-col gap-1">
          {abilities.map((ability, index) => {
            const totalCooldown =
              (ability.source.canActAt -
                ability.source.lastActedAt) /
              1000;
            const cooldownRemaining =
              Math.max(
                0,
                ability.source.canActAt - Date.now()
              ) / 1000;

            const selected =
              selectedAbility?.ability.id === ability.ability.id;

            return (
              <button
                key={index}
                onClick={() => selectAbility(ability.ability, ability.source)}
                className={`tooltip w-full`}
                style={{
                  background: `linear-gradient(to right, ${
                    selected
                      ? `rgb(0, 128, 0), rgb(0, 128, 0) ${
                          ((totalCooldown - cooldownRemaining) /
                            totalCooldown) *
                          100
                        }%, rgb(35, 35, 35) 1rem, rgb(35, 35, 35) 100%)`
                      : `rgb(38, 77, 38), rgb(38, 77, 38) ${
                          ((totalCooldown - cooldownRemaining) /
                            totalCooldown) *
                          100
                        }%, black 1rem, black 100%)`
                  }`,
                }}
              >
                {index < 9 ? `[${(index + 1) % 10}] ` : ""}
                {ability.ability.name} ({ability.source.name})
                {ability.source.amount !== undefined
                  ? ` (x${ability.source.amount})`
                  : ""}
                <AbilityTooltip
                  abilityWithSource={ability}
                  creature={gameState.self}
                />
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <strong>
          Targets ({targets.length}/{targetCount})
        </strong>
        <div className="flex flex-col gap-1">
          {(Array.from(gameState.location.entities) as Targetable[])
            .concat([gameState.location as Location])
            .map((target) => (
              <TargetEntry
                key={getTargetId(target)}
                target={target}
                toggleTarget={toggleTarget}
                selectedAbility={selectedAbility}
                gameState={gameState}
                targets={targets}
                targetCount={targetCount}
                canAct={canAct}
              />
            ))}
        </div>
      </div>
      <button onClick={quickLoot}>
        [T] Quick Loot (
        {
          gameState.location.entities.filter(
            (e) => e.definitionId === "container"
          ).length
        }
        )
      </button>
      <StatusEffectList effects={gameState.self.statusEffects} />
    </div>
  );
}
