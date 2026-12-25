"use client";

import { useEffect, useState } from "react";

export default function QuestGen() {
  const [quests, setQuests] = useState<string[]>([]);

  async function loadPreview(kind: "daily" | "quests") {
    const response = await fetch("/preview/" + kind);
    if (response.ok) setQuests(await response.json());
  }

  useEffect(() => { loadPreview("daily"); }, []);

  return (
    <div>
      <button onClick={() => loadPreview("daily")}>
        Refresh Quests
      </button>
      <button onClick={() => loadPreview("quests")}>Generate New Quest</button>
      <h1>Daily Quests</h1>
      {quests.length === 0 ? (
        <p>No quests available</p>
      ) : (
        <ul>
          {quests.map((quest) => (
            <li key={quest}>
              {quest
                .split("\n")
                .map((line, index) => (
                  <div key={index}>{line}</div>
                ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
