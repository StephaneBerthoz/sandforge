/**
 * Which of a sandbox's checkpoints each step of Back into service means: the
 * one its testers start from, the one kept for the next refresh, and the one
 * of before its refresh that is replayed.
 *
 * A checkpoint a run took first ("Checkpoint first") is none of them: it
 * holds the org as it was before that run, and goes within days. Taken for
 * the testers' start, the one of before a replay had the handoff note send
 * the testers back to a sandbox without what the replay brought.
 *
 * The page's two buttons name what they take, in the language of the page:
 * a checkpoint under one of those names is never taken for the other's. Any
 * other name says nothing, and when it was taken decides.
 */

/** A checkpoint of the org the sandbox is now, taken to its end. */
export interface RecoveryCheckpoint {
  /** Absent for a fact that names none: when it was taken decides alone. */
  name?: string;
  takenAt: string;
  keptUntilDeleted: boolean;
  /** Set when a run took it first, for its own rewind. */
  beforeRun?: true;
}

/** What "Take Before refresh…" names its checkpoint, in each language of the page. */
export const BEFORE_REFRESH_NAMES: readonly string[] = [
  'Before refresh',
  'Avant le rafraîchissement',
  'Vor der Aktualisierung',
  'Antes de la actualización',
  'Antes da atualização',
  'リフレッシュ前',
];

/** What "Take Testers' start…" names its checkpoint, in each language of the page. */
export const TESTERS_START_NAMES: readonly string[] = [
  "Testers' start",
  'Départ des testeurs',
  'Start der Tester',
  'Inicio de los testers',
  'Início dos testadores',
  'テスター開始時点',
];

/** Whether a checkpoint is under one of `names`, whatever its case. */
function namedAs(names: readonly string[], checkpoint: { name?: string }): boolean {
  const own = checkpoint.name?.trim().toLowerCase();
  return own !== undefined && names.some((name) => name.toLowerCase() === own);
}

/** The newest checkpoint a person took, else the newest a run took first: what a recovery replays. */
export function newestToReplay<T extends { beforeRun?: true }>(
  newestFirst: readonly T[],
): T | undefined {
  return newestFirst.find((one) => one.beforeRun !== true) ?? newestFirst[0];
}

/**
 * The checkpoint the testers start from, of those taken since the refresh: the
 * first one a person took once the steps that write had run — at `wroteAt` —,
 * else the first a person took. None when each was taken by a run, or for the
 * next refresh.
 */
export function testersStartOf(
  newestFirst: readonly RecoveryCheckpoint[],
  wroteAt: ReadonlyArray<string | undefined>,
): RecoveryCheckpoint | undefined {
  const own = newestFirst.filter(
    (one) => one.beforeRun !== true && !namedAs(BEFORE_REFRESH_NAMES, one),
  );
  const wrote = wroteAt.flatMap((at) => (at !== undefined ? [Date.parse(at)] : []));
  return (
    own.filter((one) => wrote.every((at) => Date.parse(one.takenAt) >= at)).at(-1) ?? own.at(-1)
  );
}

/**
 * The checkpoint kept for the next refresh: the newest a person took, kept
 * until deleted, that is not the testers' start. One that expires may be gone
 * by then. With no refresh noticed there is no recovery the testers start
 * from: `testersStart` is then none, and any other counts.
 */
export function keptForNextRefresh(
  newestFirst: readonly RecoveryCheckpoint[],
  testersStart: RecoveryCheckpoint | undefined,
): RecoveryCheckpoint | undefined {
  return newestFirst.find(
    (one) =>
      one.beforeRun !== true &&
      one.keptUntilDeleted &&
      one !== testersStart &&
      !namedAs(TESTERS_START_NAMES, one),
  );
}
