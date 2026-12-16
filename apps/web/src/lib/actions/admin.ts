"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { tournaments, getDb } from "@playverse/db";
import { eq } from "drizzle-orm";
import {
  createSessionToken,
  passwordMatches,
  SESSION_COOKIE,
  verifySessionToken,
} from "../auth";
import { finalizeBid, markUnsold, placeBid, reauctionPlayers, resetTestAuction } from "../auction";
import { createGame, renameGame, saveGame, saveScoreAdjustments } from "../games";
import { formatMoney } from "../format";
import {
  addPlayersFromCsv,
  addSquadMember,
  createTeam,
  deleteTournamentPlayer,
  importSettledCsv,
  reassignCaptain,
  removeSquadMember,
  savePlaceholders,
  savePlayerPhoto,
  updatePlayerPrice,
  updateTeam,
} from "../roster";
import type { ActionResult } from "../types";

async function assertAdmin() {
  const jar = await cookies();
  const ok = await verifySessionToken(jar.get(SESSION_COOKIE)?.value);
  if (!ok) throw new Error("Admin sign-in required");
}

function fail(error: unknown): ActionResult {
  return { ok: false, error: error instanceof Error ? error.message : "Something went wrong" };
}

function refresh() {
  revalidatePath("/board");
  revalidatePath("/leaderboard");
  revalidatePath("/admin");
  revalidatePath("/admin/tournament");
  revalidatePath("/admin/leaderboard");
  revalidatePath("/teams");
}

export async function login(formData: FormData) {
  const password = String(formData.get("password") ?? "");
  if (!passwordMatches(password)) {
    redirect("/admin/login?error=1");
  }
  const jar = await cookies();
  jar.set(SESSION_COOKIE, await createSessionToken(), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE === "true",
    path: "/",
    maxAge: 60 * 60 * 12,
  });
  redirect("/admin");
}

export async function logout() {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
  redirect("/admin/login");
}

export async function createTournament(formData: FormData) {
  await assertAdmin();
  const name = String(formData.get("name") ?? "").trim();
  if (!name) redirect("/admin/tournament?error=Name+the+tournament");
  const db = getDb();
  const existing = await db.select({ id: tournaments.id }).from(tournaments);
  const [created] = await db
    .insert(tournaments)
    .values({ name, status: existing.length === 0 ? "active" : "draft" })
    .returning();
  refresh();
  redirect(`/admin/tournament?tournament=${created.id}`);
}

export async function activateTournament(formData: FormData) {
  await assertAdmin();
  const id = String(formData.get("tournamentId") ?? "");
  const db = getDb();
  await db.update(tournaments).set({ status: "archived" }).where(eq(tournaments.status, "active"));
  await db.update(tournaments).set({ status: "active" }).where(eq(tournaments.id, id));
  refresh();
}

export async function importRoster(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  try {
    await assertAdmin();
    const tournamentId = String(formData.get("tournamentId") ?? "");
    const file = formData.get("csv");
    if (!(file instanceof File) || file.size === 0) {
      return { ok: false, error: "Choose the settled CSV" };
    }
    const result = await importSettledCsv({
      tournamentId,
      csvText: await file.text(),
    });
    refresh();
    const { saved, failed } = result.photos;
    let photos = saved ? ` Saved ${saved} photos from Google Drive.` : "";
    if (failed.length) {
      const names = failed.slice(0, 5).join(", ") + (failed.length > 5 ? ", …" : "");
      photos +=
        ` ${failed.length} photos could not be downloaded (${names}).` +
        " Share the Drive folder as “Anyone with the link can view” and import again.";
    }
    return {
      ok: true,
      message: `Imported ${result.people} people. Teams stay as they are.${photos}`,
    };
  } catch (error) {
    return fail(error);
  }
}

export async function addPlayersCsvAction(formData: FormData): Promise<ActionResult> {
  try {
    await assertAdmin();
    const file = formData.get("csv");
    if (!(file instanceof File) || file.size === 0) {
      return { ok: false, error: "Choose a CSV of players to add" };
    }
    const result = await addPlayersFromCsv({
      tournamentId: String(formData.get("tournamentId") ?? ""),
      csvText: await file.text(),
    });
    refresh();
    const count = result.added.length;
    let message = `Added ${count} player${count === 1 ? "" : "s"} to the end of the auction queue.`;
    if (result.skipped.length) {
      const names = result.skipped.slice(0, 5).join(", ") + (result.skipped.length > 5 ? ", …" : "");
      message += ` Skipped ${result.skipped.length} already in this tournament (${names}).`;
    }
    if (result.photos.saved) message += ` Saved ${result.photos.saved} photos from Google Drive.`;
    if (result.photos.failed.length) {
      message += ` ${result.photos.failed.length} photos could not be downloaded.`;
    }
    return { ok: true, message };
  } catch (error) {
    return fail(error);
  }
}

function readAmount(formData: FormData, key = "amount") {
  const text = String(formData.get(key) ?? "").replace(/[,\s₹]/g, "");
  if (!text) return 0;
  if (!/^\d+$/.test(text)) throw new Error("Enter the price as a whole number");
  return Number(text);
}

function balanceNote(teamName: string, balanceAfter: number) {
  return balanceAfter < 0
    ? ` ${teamName} is now at ${formatMoney(balanceAfter)}.`
    : ` ${teamName} has ${formatMoney(balanceAfter)} left.`;
}

export async function uploadPhoto(formData: FormData) {
  await assertAdmin();
  const tournamentId = String(formData.get("tournamentId") ?? "");
  const personId = String(formData.get("personId") ?? "");
  const file = formData.get("photo");
  if (!(file instanceof File) || file.size === 0) return;
  await savePlayerPhoto({
    tournamentId,
    personId,
    filename: file.name,
    bytes: Buffer.from(await file.arrayBuffer()),
  });
  refresh();
}

export async function reassignCaptainAction(formData: FormData): Promise<ActionResult> {
  try {
    await assertAdmin();
    await reassignCaptain({
      tournamentId: String(formData.get("tournamentId") ?? ""),
      teamId: String(formData.get("teamId") ?? ""),
      personId: String(formData.get("personId") ?? ""),
    });
    refresh();
    return { ok: true, message: "Captain updated." };
  } catch (error) {
    return fail(error);
  }
}

export async function createTeamAction(formData: FormData) {
  await assertAdmin();
  const tournamentId = String(formData.get("tournamentId") ?? "");
  const captainName = String(formData.get("captainName") ?? "");
  const file = formData.get("photo");
  const photo =
    file instanceof File && file.size > 0
      ? { filename: file.name, bytes: Buffer.from(await file.arrayBuffer()) }
      : undefined;
  try {
    await createTeam({
      tournamentId,
      captainName,
      photo,
      captain: {
        gender: String(formData.get("captainGender") ?? ""),
        department: String(formData.get("captainDepartment") ?? ""),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not create the team";
    redirect(`/admin/tournament?error=${encodeURIComponent(message)}`);
  }
  refresh();
  redirect(`/admin/tournament?tournament=${encodeURIComponent(tournamentId)}`);
}

export async function updateTeamAction(formData: FormData): Promise<ActionResult> {
  try {
    await assertAdmin();
    const file = formData.get("logo");
    const logo =
      file instanceof File && file.size > 0
        ? { filename: file.name, bytes: Buffer.from(await file.arrayBuffer()) }
        : undefined;
    const captainFile = formData.get("captainPhoto");
    const captainPhoto =
      captainFile instanceof File && captainFile.size > 0
        ? { filename: captainFile.name, bytes: Buffer.from(await captainFile.arrayBuffer()) }
        : undefined;
    await updateTeam({
      tournamentId: String(formData.get("tournamentId") ?? ""),
      teamId: String(formData.get("teamId") ?? ""),
      name: String(formData.get("name") ?? ""),
      logo,
      captainPhoto,
      captain: {
        gender: String(formData.get("captainGender") ?? ""),
        department: String(formData.get("captainDepartment") ?? ""),
      },
    });
    refresh();
    return { ok: true, message: "Team saved." };
  } catch (error) {
    return fail(error);
  }
}

export async function addPlayerAction(formData: FormData): Promise<ActionResult> {
  try {
    await assertAdmin();
    const added = await addSquadMember({
      tournamentId: String(formData.get("tournamentId") ?? ""),
      teamId: String(formData.get("teamId") ?? ""),
      tournamentPlayerId: String(formData.get("tournamentPlayerId") ?? ""),
      amount: readAmount(formData),
    });
    refresh();
    return {
      ok: true,
      message: `${added.name} added to the squad.${balanceNote(added.teamName, added.balanceAfter)}`,
    };
  } catch (error) {
    return fail(error);
  }
}

export async function removePlayerAction(formData: FormData): Promise<ActionResult> {
  try {
    await assertAdmin();
    await removeSquadMember({
      tournamentId: String(formData.get("tournamentId") ?? ""),
      teamId: String(formData.get("teamId") ?? ""),
      tournamentPlayerId: String(formData.get("tournamentPlayerId") ?? ""),
    });
    refresh();
    return { ok: true, message: "Player removed and the bid was returned." };
  } catch (error) {
    return fail(error);
  }
}

export async function updatePlayerPriceAction(formData: FormData): Promise<ActionResult> {
  try {
    await assertAdmin();
    const text = String(formData.get("amount") ?? "").replace(/[,\s₹]/g, "");
    if (!/^\d+$/.test(text)) throw new Error("Enter the price as a whole number");
    const updated = await updatePlayerPrice({
      tournamentId: String(formData.get("tournamentId") ?? ""),
      teamId: String(formData.get("teamId") ?? ""),
      tournamentPlayerId: String(formData.get("tournamentPlayerId") ?? ""),
      amount: Number(text),
    });
    refresh();
    return { ok: true, message: `Price updated.${balanceNote(updated.teamName, updated.balanceAfter)}` };
  } catch (error) {
    return fail(error);
  }
}

export async function deletePlayerAction(formData: FormData): Promise<ActionResult> {
  try {
    await assertAdmin();
    const deleted = await deleteTournamentPlayer({
      tournamentId: String(formData.get("tournamentId") ?? ""),
      tournamentPlayerId: String(formData.get("tournamentPlayerId") ?? ""),
    });
    refresh();
    const from = deleted.teamName ? ` and refunded to ${deleted.teamName}` : "";
    return { ok: true, message: `${deleted.name} deleted${from}.` };
  } catch (error) {
    return fail(error);
  }
}

export async function reauctionAction(formData: FormData): Promise<ActionResult> {
  try {
    await assertAdmin();
    const text = String(formData.get("minBid") ?? "").replace(/[,\s₹]/g, "");
    if (!/^\d+$/.test(text)) throw new Error("Enter the minimum bid as a whole number");
    const result = await reauctionPlayers({
      tournamentId: String(formData.get("tournamentId") ?? ""),
      tournamentPlayerIds: formData.getAll("tournamentPlayerId").map(String),
      minBid: Number(text),
    });
    refresh();
    const opened = result.opened ? ` ${result.opened} is up now.` : "";
    return {
      ok: true,
      message: `${result.count} player${result.count === 1 ? "" : "s"} sent back to auction.${opened}`,
    };
  } catch (error) {
    return fail(error);
  }
}

export async function savePlaceholdersAction(formData: FormData): Promise<ActionResult> {
  try {
    await assertAdmin();
    const tournamentId = String(formData.get("tournamentId") ?? "");
    const readOptional = (key: string) => {
      const text = String(formData.get(key) ?? "").trim();
      if (!text) return null;
      if (!/^-?\d+$/.test(text)) throw new Error(`${key} needs to be a whole number or blank`);
      return Number(text);
    };
    const teamIds = formData.getAll("penaltyTeamId").map(String);
    const penaltyValues = formData.getAll("penaltyValue").map(String);
    const penalties = teamIds.map((teamId, index) => {
      const text = (penaltyValues[index] ?? "").trim();
      if (!text) return { teamId, penalty: null };
      if (!/^-?\d+$/.test(text)) throw new Error("Penalty needs to be a whole number or blank");
      return { teamId, penalty: Number(text) };
    });
    const previous = String(formData.get("previousTournamentId") ?? "").trim();
    await savePlaceholders({
      tournamentId,
      previousTournamentId: previous || null,
      minBid: readOptional("minBid"),
      maxBid: readOptional("maxBid"),
      bidJump: readOptional("bidJump"),
      penalties,
    });
    refresh();
    return { ok: true, message: "Saved. Bids still follow the fixed purse and increment rules." };
  } catch (error) {
    return fail(error);
  }
}

export async function placeBidAction(teamId: string, amount: number): Promise<ActionResult> {
  try {
    await assertAdmin();
    await placeBid(teamId, amount);
    refresh();
    return { ok: true };
  } catch (error) {
    if (error instanceof Error && error.name === "AuctionBuzzError") {
      refresh();
      return { ok: false, error: error.message, buzz: true };
    }
    return fail(error);
  }
}

export async function finalizeBidAction(): Promise<ActionResult> {
  try {
    await assertAdmin();
    await finalizeBid();
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function resetTestAuctionAction(): Promise<ActionResult> {
  try {
    await assertAdmin();
    const playerName = await resetTestAuction();
    refresh();
    return {
      ok: true,
      message: playerName ? `${playerName} is up.` : "Reset. No player is waiting.",
    };
  } catch (error) {
    return fail(error);
  }
}

export async function unsoldAction(): Promise<ActionResult> {
  try {
    await assertAdmin();
    await markUnsold();
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function createGameAction(formData: FormData): Promise<ActionResult> {
  try {
    await assertAdmin();
    const endedRaw = String(formData.get("endedOn") ?? "").trim();
    const optionNames = formData.getAll("brownieName").map((value) => String(value));
    const optionValues = formData.getAll("brownieValue").map((value) => String(value).trim());
    const brownieOptions = optionNames.map((name, index) => ({
      name,
      value: optionValues[index] === "" ? Number.NaN : Number(optionValues[index]),
    }));
    await createGame({
      name: String(formData.get("name") ?? ""),
      startedOn: new Date(String(formData.get("startedOn") ?? "")),
      endedOn: endedRaw ? new Date(endedRaw) : null,
      maxScore: Number(formData.get("maxScore")),
      brownieOptions,
    });
    refresh();
    return { ok: true, message: "Game added." };
  } catch (error) {
    return fail(error);
  }
}

export async function saveScoreAdjustmentsAction(input: {
  adjustments: { teamId: string; adjustment: number }[];
}): Promise<ActionResult> {
  try {
    await assertAdmin();
    await saveScoreAdjustments(input);
    refresh();
    return { ok: true, message: "Leaderboard updated." };
  } catch (error) {
    return fail(error);
  }
}

export async function renameGameAction(input: {
  gameId: string;
  name: string;
}): Promise<ActionResult> {
  try {
    await assertAdmin();
    await renameGame(input);
    refresh();
    return { ok: true, message: "Game renamed." };
  } catch (error) {
    return fail(error);
  }
}

export async function saveGameAction(input: {
  gameId: string;
  scores: { standingId: string; score: number }[];
  brownies: { standingId: string; name: string; value: number }[];
  participants: { standingId: string; personIds: string[] }[];
}): Promise<ActionResult> {
  try {
    await assertAdmin();
    await saveGame(input);
    refresh();
    return { ok: true, message: "Scores saved." };
  } catch (error) {
    return fail(error);
  }
}
