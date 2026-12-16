import {
  activityLog,
  browniePoints,
  captaincies,
  gameParticipants,
  gameStandings,
  games,
  getDb,
  people,
  squadMembers,
  tournamentPlayers,
  tournamentTeams,
  tournaments,
} from "@playverse/db";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type RosterEntry = { personId: string; name: string; isCaptain: boolean };

/** Current captain plus current squad of each team: the people who can be marked as having played. */
export async function loadTeamRosters(db: Db | Tx, teamIds: string[]) {
  const rosters = new Map<string, RosterEntry[]>();
  if (teamIds.length === 0) return rosters;
  const captainRows = await db
    .select({ teamId: captaincies.tournamentTeamId, personId: people.id, name: people.name })
    .from(captaincies)
    .innerJoin(people, eq(people.id, captaincies.personId))
    .where(and(inArray(captaincies.tournamentTeamId, teamIds), isNull(captaincies.endedAt)));
  const squadRows = await db
    .select({ teamId: squadMembers.tournamentTeamId, personId: people.id, name: people.name })
    .from(squadMembers)
    .innerJoin(tournamentPlayers, eq(tournamentPlayers.id, squadMembers.tournamentPlayerId))
    .innerJoin(people, eq(people.id, tournamentPlayers.personId))
    .where(and(inArray(squadMembers.tournamentTeamId, teamIds), isNull(squadMembers.leftAt)))
    .orderBy(asc(people.name));
  for (const row of captainRows) {
    rosters.set(row.teamId, [{ personId: row.personId, name: row.name, isCaptain: true }]);
  }
  for (const row of squadRows) {
    const list = rosters.get(row.teamId) ?? [];
    if (list.some((entry) => entry.personId === row.personId)) continue;
    list.push({ personId: row.personId, name: row.name, isCaptain: false });
    rosters.set(row.teamId, list);
  }
  return rosters;
}

export async function createGame(input: {
  name: string;
  startedOn: Date;
  endedOn: Date | null;
  maxScore: number;
  brownieOptions: { name: string; value: number }[];
}) {
  if (!input.name.trim()) throw new Error("Name the game");
  const brownieOptions = input.brownieOptions
    .map((option) => ({ name: option.name.trim(), value: option.value }))
    .filter((option) => option.name);
  const seen = new Set<string>();
  for (const option of brownieOptions) {
    if (!Number.isInteger(option.value)) {
      throw new Error(`Brownie "${option.name}" needs a whole-number value`);
    }
    const key = option.name.toLowerCase();
    if (seen.has(key)) throw new Error(`Brownie "${option.name}" is listed twice`);
    seen.add(key);
  }
  if (!Number.isInteger(input.maxScore) || input.maxScore <= 0) {
    throw new Error("Max score needs to be a whole number above zero");
  }
  if (Number.isNaN(input.startedOn.getTime())) throw new Error("Choose when the game started");
  const db = getDb();
  await db.transaction(async (tx) => {
    const [tournament] = await tx
      .select()
      .from(tournaments)
      .where(eq(tournaments.status, "active"))
      .orderBy(desc(tournaments.createdAt))
      .limit(1);
    if (!tournament) throw new Error("There is no live tournament");
    const teams = await tx
      .select({ id: tournamentTeams.id })
      .from(tournamentTeams)
      .where(eq(tournamentTeams.tournamentId, tournament.id));
    if (teams.length === 0) throw new Error("Import teams before adding a game");
    const [game] = await tx
      .insert(games)
      .values({
        tournamentId: tournament.id,
        name: input.name.trim(),
        startedOn: input.startedOn,
        endedOn: input.endedOn,
        maxScore: input.maxScore,
        brownieOptions,
      })
      .returning();
    await tx.insert(gameStandings).values(
      teams.map((team) => ({
        gameId: game.id,
        tournamentTeamId: team.id,
        score: 0,
      })),
    );
    await tx.insert(activityLog).values({
      tournamentId: tournament.id,
      actor: "admin",
      action: "game.create",
      entityType: "game",
      entityId: game.id,
      payload: { name: game.name, brownieOptions },
    });
  });
}

export async function saveScoreAdjustments(input: {
  adjustments: { teamId: string; adjustment: number }[];
}) {
  for (const item of input.adjustments) {
    if (!Number.isInteger(item.adjustment)) {
      throw new Error("Adjustments need to be whole numbers");
    }
  }
  const db = getDb();
  await db.transaction(async (tx) => {
    const [tournament] = await tx
      .select()
      .from(tournaments)
      .where(eq(tournaments.status, "active"))
      .orderBy(desc(tournaments.createdAt))
      .limit(1);
    if (!tournament) throw new Error("There is no live tournament");
    const teams = await tx
      .select()
      .from(tournamentTeams)
      .where(eq(tournamentTeams.tournamentId, tournament.id));
    const byId = new Map(teams.map((team) => [team.id, team]));
    const changes: { team: string; from: number; to: number }[] = [];
    for (const item of input.adjustments) {
      const team = byId.get(item.teamId);
      if (!team) throw new Error("A team is not in the live tournament");
      if (team.scoreAdjustment === item.adjustment) continue;
      await tx
        .update(tournamentTeams)
        .set({ scoreAdjustment: item.adjustment })
        .where(eq(tournamentTeams.id, team.id));
      changes.push({ team: team.name, from: team.scoreAdjustment, to: item.adjustment });
    }
    if (changes.length === 0) return;
    await tx.insert(activityLog).values({
      tournamentId: tournament.id,
      actor: "admin",
      action: "leaderboard.adjust",
      entityType: "tournament",
      entityId: tournament.id,
      payload: { changes },
    });
  });
}

export async function renameGame(input: { gameId: string; name: string }) {
  const name = input.name.trim();
  if (!name) throw new Error("Name the game");
  const db = getDb();
  await db.transaction(async (tx) => {
    const [game] = await tx.select().from(games).where(eq(games.id, input.gameId)).limit(1);
    if (!game) throw new Error("Game not found");
    if (game.name === name) return;
    await tx.update(games).set({ name }).where(eq(games.id, game.id));
    await tx.insert(activityLog).values({
      tournamentId: game.tournamentId,
      actor: "admin",
      action: "game.rename",
      entityType: "game",
      entityId: game.id,
      payload: { from: game.name, to: name },
    });
  });
}

export async function saveGame(input: {
  gameId: string;
  scores: { standingId: string; score: number }[];
  brownies: { standingId: string; name: string; value: number }[];
  participants: { standingId: string; personIds: string[] }[];
}) {
  const db = getDb();
  await db.transaction(async (tx) => {
    const [game] = await tx.select().from(games).where(eq(games.id, input.gameId)).limit(1);
    if (!game) throw new Error("Game not found");
    const standings = await tx
      .select()
      .from(gameStandings)
      .where(eq(gameStandings.gameId, game.id));
    const standingIds = new Set(standings.map((standing) => standing.id));

    for (const score of input.scores) {
      if (!standingIds.has(score.standingId)) continue;
      if (!Number.isInteger(score.score)) throw new Error("Scores need to be whole numbers");
      await tx
        .update(gameStandings)
        .set({ score: score.score })
        .where(and(eq(gameStandings.id, score.standingId), eq(gameStandings.gameId, game.id)));
    }

    for (const standing of standings) {
      await tx.delete(browniePoints).where(eq(browniePoints.gameStandingId, standing.id));
    }
    const brownieRows = input.brownies.filter(
      (brownie) => brownie.name.trim() && standingIds.has(brownie.standingId),
    );
    const options = new Map(
      game.brownieOptions.map((option) => [option.name.toLowerCase(), option]),
    );
    for (const brownie of brownieRows) {
      if (options.size > 0) {
        const option = options.get(brownie.name.trim().toLowerCase());
        if (!option) throw new Error(`"${brownie.name}" is not a brownie option for this game`);
        brownie.name = option.name;
        brownie.value = option.value;
      }
      if (!Number.isInteger(brownie.value)) {
        throw new Error("Brownie values need to be whole numbers");
      }
    }
    if (brownieRows.length > 0) {
      await tx.insert(browniePoints).values(
        brownieRows.map((brownie) => ({
          gameStandingId: brownie.standingId,
          name: brownie.name.trim(),
          value: brownie.value,
        })),
      );
    }

    const rosters = await loadTeamRosters(
      tx,
      standings.map((standing) => standing.tournamentTeamId),
    );
    const previous = standingIds.size
      ? await tx
          .select()
          .from(gameParticipants)
          .where(inArray(gameParticipants.gameStandingId, [...standingIds]))
      : [];
    const participantRows: { gameStandingId: string; personId: string }[] = [];
    for (const entry of input.participants) {
      const standing = standings.find((item) => item.id === entry.standingId);
      if (!standing) continue;
      const allowed = new Set([
        ...(rosters.get(standing.tournamentTeamId) ?? []).map((member) => member.personId),
        ...previous.filter((row) => row.gameStandingId === standing.id).map((row) => row.personId),
      ]);
      for (const personId of new Set(entry.personIds)) {
        if (!allowed.has(personId)) throw new Error("A selected player is not on that team");
        participantRows.push({ gameStandingId: standing.id, personId });
      }
      await tx.delete(gameParticipants).where(eq(gameParticipants.gameStandingId, standing.id));
    }
    if (participantRows.length > 0) {
      await tx.insert(gameParticipants).values(participantRows);
    }

    await tx.insert(activityLog).values({
      tournamentId: game.tournamentId,
      actor: "admin",
      action: "game.save",
      entityType: "game",
      entityId: game.id,
      payload: { name: game.name },
    });
  });
}
