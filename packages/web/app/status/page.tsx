"use client";

import type { ServerStatus } from "@rmud3/sdk";
import ItemTooltip from "components/ItemTooltip";
import { useEffect, useState } from "react";

const tabs = ["Players", "Guilds", "Chat"] as const;
type Tab = "Messages" | typeof tabs[number];


export default function StatusPage() {
  const [data, setData] = useState<ServerStatus>();
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Tab>("Messages");
  const [selected, setSelected] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch("/api/status", { signal: controller.signal });
        if (!response.ok) throw new Error();
        setData(await response.json());
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 5000);
    }
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  const rankings = tab === "Players" ? data?.players : data?.guilds;
  const profile = rankings?.find(row => row.id === selected);

  function open(view: Tab, id?: string) {
    setSelected(id);
    setTab(view);
  }

  return (
    <div className="flex flex-col h-dvh">
      <header className="flex items-center justify-between border-b">
        <nav className="flex">
          {tabs.map(view => (
            <button key={view} aria-pressed={tab === view}
              className="px-1 aria-pressed:bg-gray-600"
              onClick={() => open(view === tab ? "Messages" : view)}>
              {view}
            </button>
          ))}
        </nav>
        <span>{data?.players.filter(p => p.online).length ?? "…"} online</span>
      </header>
      {failed && <p role="alert">Retrying…</p>}
      <div className="flex flex-1 min-h-0 flex-col sm:flex-row">
        <ul aria-label="Server messages" className="grow overflow-y-auto break-words flex flex-col-reverse">
          {data?.messages.slice().reverse().map((message, i) =>
            <li key={i}>{message}</li>
          )}
          {data && !data.messages.length && <li>No messages yet.</li>}
        </ul>
        {data && tab !== "Messages" && (
          <section className="border overflow-y-auto break-words max-h-[65vh] sm:max-h-none sm:w-1/3 sm:shrink-0">
            {tab === "Chat" ? (
              <ul className="flex flex-col">
                {data.chat.slice().reverse().map(({ user, message }, i) =>
                  <li key={i}><strong>{user}:</strong> {message}</li>
                )}
                {!data.chat.length && <li>No chat yet.</li>}
              </ul>
            ) : profile ? (
              <>
                <button onClick={() => open(tab)}>← {tab}</button>
                <h2 className="text-xl mt-1">{profile.name}</h2>
                <p>Level {profile.level} · {Math.round(profile.xp).toLocaleString()} XP</p>
                {"equipment" in profile ? (
                  <>
                    <p>{profile.online ? "Online" : "Offline"}</p>
                    <p>HP: {profile.health.toFixed()}/{profile.maxHealth.toFixed()}</p>
                    {data.guilds.filter(g => g.id === profile.guildId).map(g =>
                      <button className="underline" key={g.id} onClick={() => open("Guilds", g.id)}>{g.name}</button>
                    )}
                    <h3 className="mt-1">Ability Scores</h3>
                    <ul>
                      {Object.entries(profile.abilityScores).map(([ability, base]) => {
                        const val = profile.effectiveAbilityScores[ability];
                        return (
                          <li key={ability}>
                            {ability}: {val.toFixed(1)} ({base} base + {(val - base).toFixed(1)} bonus)
                          </li>
                        );
                      })}
                    </ul>
                    <h3 className="mt-1">Equipment</h3>
                    {!profile.equipment.length && "Nothing equipped."}
                    {profile.equipment.map((item, i) => (
                      <div key={i}>
                        <span className="tooltip">
                          <button className="underline decoration-dotted">{item.name}</button>
                          <ItemTooltip item={item} side="right" />
                        </span>
                      </div>
                    ))}
                    <h3 className="mt-1">Inventory</h3>
                    {!profile.inventory.length && "Nothing in inventory."}
                    {profile.inventory.map((item, i) => (
                      <div key={i}>
                        <span className="tooltip">
                          <button className="underline decoration-dotted">
                            {item.name}{item.amount > 1 ? ` x${item.amount}` : ""}
                          </button>
                          <ItemTooltip item={item} side="right" />
                        </span>
                      </div>
                    ))}
                  </>
                ) : (
                  <>
                    <h3 className="mt-1">Members ({profile.members.length})</h3>
                    {data.players.filter(p => profile.members.includes(p.id)).map(p =>
                      <button key={p.id} className="block underline hover:text-gray-300" onClick={() => open("Players", p.id)}>
                        {p.name} {p.id === profile.owner && "(Owner)"} · Level {p.level}
                      </button>
                    )}
                  </>
                )}
              </>
            ) : (
              <>
                {!rankings?.length && <p>No {tab.toLowerCase()} yet.</p>}
                {rankings?.map((row, i) => (
                  <button key={row.id} className="flex w-full justify-between gap-2 text-left border-0"
                    onClick={() => setSelected(row.id)}>
                    <span>{i + 1}. {row.name} <span className="text-gray-400">Lv. {row.level}</span>
                      {"online" in row && row.online && <span className="text-green-400"> ●</span>}
                    </span>
                    <span className="tabular-nums">{Math.round(row.xp).toLocaleString()} XP</span>
                  </button>
                ))}
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
