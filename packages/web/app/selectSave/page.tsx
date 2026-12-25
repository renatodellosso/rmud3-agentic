"use client";

import { client } from "lib/socket";
import Link from "next/link";
import { useEffect, useState } from "react";

import type { PlayerSave } from "@rmud3/sdk";
import { Difficulty, difficultyOptions } from "@rmud3/sdk/protocol";
import useRedirectIfSessionIdIsNotPresent from "lib/hooks/useRedirectIfSessionIdIsNotPresent";
import DifficultyDescription from "@/components/DifficultyDescription";

function PlayerSaveCard({
  save,
  isPrimary,
}: {
  save: PlayerSave;
  isPrimary: boolean;
}) {
  function selectSave() {
    client.selectSave(save.progress._id).then(() => {
      location.href = "/play";
    });
  }

  function deleteSave() {
    if (
      !confirm(
        `Are you sure you want to delete the save: ${save.instance.saveName} ${
          difficultyOptions[save.instance.difficulty]?.name
        }?`
      )
    ) {
      return;
    }

    client.deleteSave(save.progress._id);
    location.reload();
  }

  function setPrimarySave() {
    if (isPrimary) {
      return;
    }

    client.setPrimarySave(save.instance._id);
    location.reload();
  }

  return (
    <div className="flex justify-between gap-2 w-full">
      <button onClick={selectSave} className="w-3/4">
        {save.instance.saveName} (
        {difficultyOptions[save.instance.difficulty]?.name})
      </button>
      <button onClick={deleteSave} className="px-1 hover:bg-red-500!">
        Delete
      </button>
      <button
        onClick={setPrimarySave}
        disabled={isPrimary}
        className="px-1 tooltip"
      >
        {isPrimary ? "Selected" : "Set"} as Primary
        <div className="tooltip-text w-48">
          {isPrimary
            ? "This save is currently set as the primary save."
            : "Set this save as the one to use for Discord commands"}
        </div>
      </button>
    </div>
  );
}

export default function SelectSave() {
  useRedirectIfSessionIdIsNotPresent();
  const [saves, setSaves] = useState<PlayerSave[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [selectedDifficulty, setSelectedDifficulty] = useState(
    Difficulty.Normal
  );
  const [discordLinkCode, setDiscordLinkCode] = useState("Loading...");
  const [linkedDiscordAccount, setLinkedDiscordAccount] = useState(false);
  const [primarySaveId, setPrimarySaveId] = useState<string>();
  const [error, setError] = useState("");

  useEffect(() => {
    const sessionId = localStorage.getItem("sessionId");
    if (!sessionId) {
      window.location.href = "/signin";
      return;
    }

    client.resume(sessionId).then(async success => {
      if (!success) {
        localStorage.removeItem("sessionId");
        window.location.href = "/signin";
        return;
      }
      const data = await client.listSaves();
      setSaves(data.saves);
      setDiscordLinkCode(data.discordLinkCode);
      setLinkedDiscordAccount(data.linkedDiscordAccount);
      setPrimarySaveId(data.primarySaveId);
    }).catch(error => setError(error.message));
  }, []);

  function createNewSave() {
    if (typeof saveName !== "string") {
      setError("Save name must be a string");
      return;
    }

    setSubmitting(true);
    setError("");

    client.createSave(saveName, selectedDifficulty).then(() => {
      location.href = "/play";
    });
  }

  return (
    <div className="h-screen flex flex-col">
      <div>
        <Link href="/" className="text-3xl text-white font-bold">
          RMUD3
        </Link>
        {linkedDiscordAccount ? (
          <div>Discord account linked successfully.</div>
        ) : (
          <div className="w-1/3">
            <span className="animate-pulse">NOTICE:</span> Link your Discord
            account by running the command{" "}
            <span className="font-mono">/link {discordLinkCode}</span> in the
            RMUD3 Discord server
          </div>
        )}
      </div>
      <div className="grow flex flex-col justify-center items-center">
        <h1 className="text-xl text-center">Select a save:</h1>
        <div className="w-1/2 flex flex-col items-center mt-4 gap-2">
          {saves.map((save) => (
            <PlayerSaveCard
              key={save.instance._id}
              save={save}
              isPrimary={primarySaveId === save.instance._id}
            />
          ))}
          <input
            type="text"
            name="save name"
            placeholder="New Save Name"
            disabled={submitting}
            value={saveName}
            onChange={(e) => setSaveName(e.target.value)}
            className="w-full mt-6"
          />
          <div className="flex w-full gap-2">
            <div>Difficulty:</div>
            {Object.values(Difficulty).map((difficulty) => (
              <button
                key={difficulty}
                disabled={selectedDifficulty == difficulty}
                onClick={() => setSelectedDifficulty(difficulty)}
                className="px-1"
              >
                {difficultyOptions[difficulty].name}
              </button>
            ))}
          </div>
          <DifficultyDescription difficulty={selectedDifficulty} />
          <button onClick={createNewSave} className="w-full">
            Create New Save
          </button>
          {error && <p className="text-red-500">{error}</p>}
        </div>
      </div>
    </div>
  );
}
