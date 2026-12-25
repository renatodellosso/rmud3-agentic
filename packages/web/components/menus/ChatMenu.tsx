import { useGameCommand } from "lib/socket";
import type { GameState } from "@rmud3/sdk";
import { FormEvent, useState } from "react";

export default function ChatMenu({ gameState }: { gameState: GameState }) {
  const sendGameCommand = useGameCommand();
  const [message, setMessage] = useState("");

  const { chatMessages } = gameState;

  function sendMessage(e: FormEvent) {
    e.preventDefault();
    sendGameCommand("chat", message).then(result => {
      if (result?.success) setMessage(current => current === message ? "" : current);
    });
  }

  return (
    <div className="border w-1/6 h-full flex flex-col justify-between gap-2">
      <h2 className="text-lg">Chat</h2>
      <ul className="grow w-full flex flex-col-reverse h-full overflow-y-scroll">
        {chatMessages.toReversed().map((msg, index) => (
          <li key={index}>
            <strong>{msg.user}:</strong> {msg.message}
          </li>
        ))}
      </ul>
      <form onSubmit={sendMessage} className="flex">
        <input
          type="text"
          name="message"
          placeholder="Type your message..."
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          className="grow"
        />
        <button type="submit">Send</button>
      </form>
    </div>
  );
}
