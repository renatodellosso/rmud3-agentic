import useActionBar from "lib/hooks/useActionBar";
import type { GameState } from "@rmud3/sdk";

export default function PrimaryActionBar({
  gameState,
  className,
}: {
  gameState: GameState;
  className?: string;
}) {
  const actions = useActionBar(gameState);

  return (
    <div className={`border-t flex ${className}`}>
      {actions.map((action, index) => (
        <button
          key={index}
          className="grow text-wrap"
          onClick={() => {
            action.action();
          }}
        >
          {action.text}
        </button>
      ))}
    </div>
  );
}
