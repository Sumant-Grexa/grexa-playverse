"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  createGameAction,
  renameGameAction,
  saveGameAction,
  saveScoreAdjustmentsAction,
} from "@/lib/actions/admin";
import { formatWhen } from "@/lib/format";
import type { LeaderboardPayload } from "@/lib/types";

type DraftBrownie = { key: string; name: string; value: string };
type DraftOption = { key: string; name: string; value: string };

function blankOption(): DraftOption {
  return { key: crypto.randomUUID(), name: "", value: "" };
}

type ActionRun = (
  task: () => Promise<{ ok: boolean; error?: string; message?: string }>,
) => Promise<boolean>;

const WHOLE = /^-?\d+$/;

/** Main leaderboard: per-team hand adjustment on top of the over-purse penalty and game points. */
function TotalsEditor({
  totals,
  pending,
  run,
}: {
  totals: LeaderboardPayload["totals"];
  pending: boolean;
  run: ActionRun;
}) {
  const [draft, setDraft] = useState<Record<string, { adjustment: string; total: string }>>(
    () =>
      Object.fromEntries(
        totals.map((team) => [
          team.teamId,
          { adjustment: String(team.adjustment), total: String(team.total) },
        ]),
      ),
  );

  // Everything except the hand adjustment: over-purse penalty plus game points.
  const base = (team: LeaderboardPayload["totals"][number]) => team.total - team.adjustment;

  function setAdjustment(team: LeaderboardPayload["totals"][number], text: string) {
    setDraft((current) => ({
      ...current,
      [team.teamId]: {
        adjustment: text,
        total: WHOLE.test(text.trim())
          ? String(base(team) + Number(text))
          : current[team.teamId]?.total ?? "",
      },
    }));
  }

  function setTotal(team: LeaderboardPayload["totals"][number], text: string) {
    setDraft((current) => ({
      ...current,
      [team.teamId]: {
        total: text,
        adjustment: WHOLE.test(text.trim())
          ? String(Number(text) - base(team))
          : current[team.teamId]?.adjustment ?? "",
      },
    }));
  }

  if (totals.length === 0) return null;

  return (
    <form
      className="arcade-panel p-6"
      onSubmit={(event) => {
        event.preventDefault();
        const adjustments: { teamId: string; adjustment: number }[] = [];
        for (const team of totals) {
          const text = (draft[team.teamId]?.adjustment ?? "").trim() || "0";
          if (!WHOLE.test(text)) {
            void run(async () => ({
              ok: false,
              error: `${team.teamName}: the adjustment needs to be a whole number`,
            }));
            return;
          }
          adjustments.push({ teamId: team.teamId, adjustment: Number(text) });
        }
        void run(() => saveScoreAdjustmentsAction({ adjustments }));
      }}
    >
      <h2 className="pixel-label text-bid">Main leaderboard</h2>
      <p className="mt-2 text-sm text-mist/70">
        Change a team&apos;s adjustment, or type the total you want and the adjustment is worked
        out for you. Game scores saved later still add on top.
      </p>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-mist/70">
            <tr>
              <th className="py-2 pr-3 font-normal">Team</th>
              <th className="py-2 pr-3 font-normal">Over-purse</th>
              <th className="py-2 pr-3 font-normal">Games</th>
              <th className="py-2 pr-3 font-normal">Adjustment</th>
              <th className="py-2 font-normal">Total</th>
            </tr>
          </thead>
          <tbody>
            {totals.map((team) => (
              <tr key={team.teamId} className="border-t border-bid/20">
                <td className="py-2 pr-3 text-paper">{team.teamName}</td>
                <td className={`py-2 pr-3 ${team.squadGap < 0 ? "text-danger" : ""}`}>
                  {team.squadGap}
                </td>
                <td className="py-2 pr-3">{base(team) - team.squadGap}</td>
                <td className="py-2 pr-3">
                  <input
                    aria-label={`${team.teamName} adjustment`}
                    value={draft[team.teamId]?.adjustment ?? ""}
                    onChange={(event) => setAdjustment(team, event.target.value)}
                    inputMode="numeric"
                    className="field w-24"
                  />
                </td>
                <td className="py-2">
                  <input
                    aria-label={`${team.teamName} total`}
                    value={draft[team.teamId]?.total ?? ""}
                    onChange={(event) => setTotal(team, event.target.value)}
                    inputMode="numeric"
                    className="field w-24"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button type="submit" disabled={pending} className="btn btn-gold mt-4">
        Save leaderboard
      </button>
    </form>
  );
}

export function ScoreEditor({ initial }: { initial: LeaderboardPayload }) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [options, setOptions] = useState<DraftOption[]>([]);
  const [renaming, setRenaming] = useState<Record<string, string>>({});

  function stopRenaming(gameId: string) {
    setRenaming((current) => {
      const next = { ...current };
      delete next[gameId];
      return next;
    });
  }

  async function saveName(gameId: string) {
    const name = renaming[gameId] ?? "";
    const ok = await run(() => renameGameAction({ gameId, name }));
    if (ok) stopRenaming(gameId);
  }
  const [played, setPlayed] = useState<Record<string, string[]>>(() => {
    const next: Record<string, string[]> = {};
    for (const game of initial.games) {
      for (const row of game.rows) next[row.standingId] = row.playedPersonIds;
    }
    return next;
  });

  function togglePlayed(standingId: string, personId: string) {
    setPlayed((current) => {
      const list = current[standingId] ?? [];
      return {
        ...current,
        [standingId]: list.includes(personId)
          ? list.filter((id) => id !== personId)
          : [...list, personId],
      };
    });
  }
  const [drafts, setDrafts] = useState<Record<string, DraftBrownie[]>>(() => {
    const next: Record<string, DraftBrownie[]> = {};
    for (const game of initial.games) {
      for (const row of game.rows) {
        next[row.standingId] = row.brownies.map((brownie) => ({
          key: brownie.id,
          name: brownie.name,
          value: String(brownie.value),
        }));
      }
    }
    return next;
  });

  async function run(
    task: () => Promise<{ ok: boolean; error?: string; message?: string }>,
  ) {
    setPending(true);
    const result = await task();
    setPending(false);
    setMessage(
      result.ok
        ? (result.message ?? "Saved.")
        : (result.error ?? "Could not save"),
    );
    if (result.ok) router.refresh();
    return result.ok;
  }

  function updateOption(key: string, patch: Partial<DraftOption>) {
    setOptions((current) =>
      current.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-8 px-4 pb-16">
      <TotalsEditor
        key={initial.totals.map((team) => `${team.teamId}:${team.total}:${team.adjustment}`).join()}
        totals={initial.totals}
        pending={pending}
        run={run}
      />
      <form
        className="arcade-panel p-6"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const ok = await run(() => createGameAction(new FormData(form)));
          if (ok) {
            form.reset();
            setOptions([]);
          }
        }}
      >
        <h1 className="pixel-label text-bid">Scores</h1>
        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <label>
            Game name
            <input name="name" required className="field" />
          </label>
          <label>
            Max score
            <input
              name="maxScore"
              required
              inputMode="numeric"
              className="field"
            />
          </label>
          <label>
            Started
            <input
              name="startedOn"
              type="datetime-local"
              required
              className="field"
            />
          </label>
          <label>
            Ended
            <input name="endedOn" type="datetime-local" className="field" />
          </label>
        </div>
        <fieldset className="mt-5 rounded-2xl border border-bid/30 p-4">
          <legend className="px-2">Brownie point options</legend>
          <p className="text-sm text-mist/70">
            Optional. List the brownies teams can earn in this game. When
            scoring, each team picks from these. Leave empty to allow free-text
            brownies.
          </p>
          <div className="mt-3 space-y-2">
            {options.map((option, index) => (
              <div key={option.key} className="flex items-center gap-2">
                <input
                  name="brownieName"
                  value={option.name}
                  onChange={(event) =>
                    updateOption(option.key, { name: event.target.value })
                  }
                  placeholder={`Brownie ${index + 1} name`}
                  required
                  className="field"
                />
                <input
                  name="brownieValue"
                  value={option.value}
                  onChange={(event) =>
                    updateOption(option.key, { value: event.target.value })
                  }
                  placeholder="Points"
                  inputMode="numeric"
                  required
                  className="field w-28"
                />
                <button
                  type="button"
                  aria-label={`Remove brownie ${index + 1}`}
                  className="text-sm text-danger underline"
                  onClick={() =>
                    setOptions((current) =>
                      current.filter((item) => item.key !== option.key),
                    )
                  }
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              className="text-sm underline"
              onClick={() =>
                setOptions((current) => [...current, blankOption()])
              }
            >
              Add brownie option
            </button>
          </div>
        </fieldset>
        <button type="submit" disabled={pending} className="btn btn-cyan mt-4">
          Add game
        </button>
      </form>

      {message ? <p className="text-gold">{message}</p> : null}

      {initial.games.map((game) => (
        <form
          key={game.id}
          className="arcade-panel arcade-panel-cyan p-6"
          onSubmit={(event) => {
            event.preventDefault();
            const scores = game.rows.map((row) => {
              const field = new FormData(event.currentTarget).get(
                `score-${row.standingId}`,
              );
              return { standingId: row.standingId, score: Number(field) };
            });
            const brownies = game.rows.flatMap((row) =>
              (drafts[row.standingId] ?? [])
                .filter((brownie) => brownie.name.trim())
                .map((brownie) => ({
                  standingId: row.standingId,
                  name: brownie.name,
                  value: Number(brownie.value),
                })),
            );
            const participants = game.rows.map((row) => ({
              standingId: row.standingId,
              personIds: played[row.standingId] ?? [],
            }));
            void run(() =>
              saveGameAction({
                gameId: game.id,
                scores,
                brownies,
                participants,
              }),
            );
          }}
        >
          {renaming[game.id] !== undefined ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label="Game name"
                value={renaming[game.id]}
                autoFocus
                onChange={(event) =>
                  setRenaming((current) => ({
                    ...current,
                    [game.id]: event.target.value,
                  }))
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void saveName(game.id);
                  } else if (event.key === "Escape") {
                    stopRenaming(game.id);
                  }
                }}
                className="field max-w-md"
              />
              <button
                type="button"
                disabled={pending}
                className="btn btn-cyan"
                onClick={() => void saveName(game.id)}
              >
                Save name
              </button>
              <button
                type="button"
                className="text-sm underline"
                onClick={() => stopRenaming(game.id)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-baseline gap-3">
              <h2 className="font-sans text-3xl font-semibold text-paper">
                {game.name}
              </h2>
              <button
                type="button"
                className="text-sm underline"
                onClick={() =>
                  setRenaming((current) => ({
                    ...current,
                    [game.id]: game.name,
                  }))
                }
              >
                Rename
              </button>
            </div>
          )}
          <p className="mt-2 text-sm text-mist/70">
            {formatWhen(game.startedOn)} · max {game.maxScore}.{" "}
            {game.brownieOptions.length
              ? `Brownies: ${game.brownieOptions.map((option) => `${option.name} (${option.value})`).join(", ")}.`
              : "Brownie names are free text."}
          </p>
          <div className="mt-4 space-y-5">
            {game.rows.map((row) => (
              <details
                key={row.standingId}
                className="group rounded-2xl border border-bid/30 p-4"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
                  <span className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className="inline-block transition-transform group-open:rotate-90"
                    >
                      ▸
                    </span>
                    {row.teamName}
                  </span>
                  <span className="text-sm text-mist/70">
                    Score {row.score} · Total {row.total} · Played{" "}
                    {(played[row.standingId] ?? []).length}/{row.roster.length}
                  </span>
                </summary>
                <label className="mt-4 block max-w-xs">
                  Score
                  <input
                    name={`score-${row.standingId}`}
                    defaultValue={row.score}
                    inputMode="numeric"
                    className="field"
                  />
                </label>
                <div className="mt-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm">
                      Played this match ({(played[row.standingId] ?? []).length}
                      /{row.roster.length})
                    </span>
                    {row.roster.length ? (
                      <button
                        type="button"
                        className="text-sm underline"
                        onClick={() =>
                          setPlayed((current) => ({
                            ...current,
                            [row.standingId]:
                              (current[row.standingId] ?? []).length ===
                              row.roster.length
                                ? []
                                : row.roster.map((member) => member.personId),
                          }))
                        }
                      >
                        {(played[row.standingId] ?? []).length ===
                        row.roster.length
                          ? "Clear all"
                          : "Select all"}
                      </button>
                    ) : null}
                  </div>
                  {row.roster.length === 0 ? (
                    <p className="mt-2 text-sm text-mist/60">
                      This team has no players yet.
                    </p>
                  ) : (
                    <div className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2 md:grid-cols-3">
                      {row.roster.map((member) => (
                        <label
                          key={member.personId}
                          className="flex cursor-pointer items-center gap-2 text-sm"
                        >
                          <input
                            type="checkbox"
                            checked={(played[row.standingId] ?? []).includes(
                              member.personId,
                            )}
                            onChange={() =>
                              togglePlayed(row.standingId, member.personId)
                            }
                          />
                          <span>
                            {member.name}
                            {member.isCaptain ? (
                              <span className="ml-1 text-mist/60">(C)</span>
                            ) : null}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
                <div className="mt-3 space-y-2">
                  {(drafts[row.standingId] ?? []).map((brownie) => (
                    <div key={brownie.key} className="flex items-center gap-2">
                      {game.brownieOptions.length ? (
                        <select
                          value={brownie.name}
                          onChange={(event) => {
                            const option = game.brownieOptions.find(
                              (item) => item.name === event.target.value,
                            );
                            setDrafts((current) => ({
                              ...current,
                              [row.standingId]: (
                                current[row.standingId] ?? []
                              ).map((item) =>
                                item.key === brownie.key
                                  ? {
                                      ...item,
                                      name: event.target.value,
                                      value: String(option?.value ?? 0),
                                    }
                                  : item,
                              ),
                            }));
                          }}
                          className="field"
                        >
                          <option value="">Pick a brownie</option>
                          {!game.brownieOptions.some(
                            (option) => option.name === brownie.name,
                          ) && brownie.name ? (
                            <option value={brownie.name}>
                              {brownie.name} (not an option)
                            </option>
                          ) : null}
                          {game.brownieOptions.map((option) => (
                            <option key={option.name} value={option.name}>
                              {option.name} ({option.value})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          value={brownie.name}
                          onChange={(event) =>
                            setDrafts((current) => ({
                              ...current,
                              [row.standingId]: (
                                current[row.standingId] ?? []
                              ).map((item) =>
                                item.key === brownie.key
                                  ? { ...item, name: event.target.value }
                                  : item,
                              ),
                            }))
                          }
                          placeholder="Brownie name"
                          className="field"
                        />
                      )}
                      <input
                        value={brownie.value}
                        readOnly={game.brownieOptions.length > 0}
                        onChange={(event) =>
                          setDrafts((current) => ({
                            ...current,
                            [row.standingId]: (
                              current[row.standingId] ?? []
                            ).map((item) =>
                              item.key === brownie.key
                                ? { ...item, value: event.target.value }
                                : item,
                            ),
                          }))
                        }
                        inputMode="numeric"
                        className="field w-24"
                      />
                      <button
                        type="button"
                        aria-label="Remove brownie"
                        className="text-sm text-danger underline"
                        onClick={() =>
                          setDrafts((current) => ({
                            ...current,
                            [row.standingId]: (
                              current[row.standingId] ?? []
                            ).filter((item) => item.key !== brownie.key),
                          }))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="text-sm underline"
                    onClick={() =>
                      setDrafts((current) => ({
                        ...current,
                        [row.standingId]: [
                          ...(current[row.standingId] ?? []),
                          { key: crypto.randomUUID(), name: "", value: "0" },
                        ],
                      }))
                    }
                  >
                    Add brownie
                  </button>
                </div>
              </details>
            ))}
          </div>
          <button
            type="submit"
            disabled={pending}
            className="btn btn-gold mt-4"
          >
            Save scores
          </button>
        </form>
      ))}
    </div>
  );
}
