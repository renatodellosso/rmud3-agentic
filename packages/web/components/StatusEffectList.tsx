
import type { StatusEffect as StatusEffectInstance } from "@rmud3/sdk";
import { useEffect, useState } from "react";

export default function StatusEffectList({
  effects,
}: {
  effects: StatusEffectInstance[];
}) {
  const [render, setRender] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setRender((prev) => prev + 1);
    }, 25);
    return () => clearInterval(id);
  }, []);

  return (
    <div>
      <strong>Status Effects</strong>
      <ul>
        {effects.map((effect, index) => (
          <li key={index} className="tooltip">
            {effect.name}{" "}
            {effect.strength.toFixed()} (expires in{" "}
            {Math.max((effect.expiresAt - Date.now()) / 1000, 0).toFixed(1)}s)
            <div className="tooltip-text w-48">
              {effect.description}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
