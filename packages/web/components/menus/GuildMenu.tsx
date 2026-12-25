
import { useGameCommand } from "lib/socket";
import type { PlayerView as PlayerInstance } from "@rmud3/sdk";
import type { GuildMember, ClientGuild } from "@rmud3/sdk";

function MemberEntry({
  member,
  isSelfOwner,
  selfId,
  guildId,
}: {
  member: GuildMember;
  isSelfOwner: boolean;
  selfId: string;
  guildId: string;
}) {
  const sendGameCommand = useGameCommand();
  function kick() {
    if (
      !confirm(
        `Are you sure you want to kick ${member.name} out of your guild?`
      )
    )
      return;

    sendGameCommand("kickGuildMember", guildId.toString(), member._id.toString());
  }

  return (
    <li className="flex justify-between">
      <div>
        {member.name} - lvl {member.level}
        {member.isOwner && " (Owner)"}
        {member.isOnline && " (Online)"}
      </div>
      {isSelfOwner && selfId !== member._id && (
        <button onClick={kick} className="text-red-500 hover:text-red-700">
          Kick
        </button>
      )}
    </li>
  );
}

export default function GuildMenu({
  self,
  guild,
}: {
  self: PlayerInstance;
  guild: ClientGuild;
}) {
  const perks = guild.perks;
  console.log("Guild perks:", perks);

  return (
    <div className="border w-1/5 flex flex-col gap-2">
      <h1 className="text-xl">Guild: {guild.name}</h1>
      <div>
        <strong>Progress</strong>
        <div>
          Level: {guild.level}
          <br />
          XP: {Math.round(guild.xp).toLocaleString()} /{" "}
          {guild.nextLevelXp.toLocaleString()}
        </div>
      </div>
      <div>
        <strong>Perks</strong>
        <ul>
          <li>
            Base Ability Score Bonus Multiplier:{" "}
            {(perks.baseAbilityScoreBonusMultiplier * 100).toFixed()}%
          </li>
          <li>
            XP Gain Bonus Multiplier:{" "}
            {(perks.xpGainBonusMultiplier * 100).toFixed()}%
          </li>
          <li>Shop Discount: {(perks.shopDiscount * 100).toFixed()}%</li>
          <li>
            Guild Storage Capacity:{" "}
            {perks.guildStorageCapacity.toLocaleString()} kg
          </li>
        </ul>
      </div>
      <div>
        <strong>Members</strong>
        <ul>
          {guild.memberInstances.map((member) => (
            <MemberEntry
              key={member._id.toString()}
              member={member}
              isSelfOwner={self._id === guild.owner}
              selfId={self._id}
              guildId={guild._id}
            />
          ))}
        </ul>
      </div>
    </div>
  );
}
