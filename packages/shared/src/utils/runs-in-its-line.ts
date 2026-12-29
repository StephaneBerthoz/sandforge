/**
 * The runs one run belongs with: those it took up or tried again, and those
 * that took it up or tried it again. A removal of one of them reads the
 * others, whose records the org may have touched with its own.
 */

/** A run as the line of runs it belongs to reads it: from its history entry, or the plan kept of it. */
export interface RunInLine {
  forgeId: string;
  /** The run it retried or resumed. */
  retryOf?: string;
  /** The journal it was written through, which a part resuming it goes on in. */
  journalId?: string;
}

/**
 * The runs in the line of `forgeId`, itself among them, by `forgeId`: those
 * it retried or resumed, those that retried or resumed it, and so on both
 * ways (`retryOf`); those written through one journal, which a resume goes on
 * in; and the parts the line's journals name (`journalParts`, by journal):
 * the parts of one run, each kept, and removed, apart. `runs` holds the
 * history's entries and the plans kept of runs it dropped, whose links a
 * plan kept before plans named them lacks.
 */
export function runsInItsLine(
  forgeId: string,
  runs: readonly RunInLine[],
  journalParts: ReadonlyMap<string, readonly string[]>,
): { inLine: Set<string>; journals: Set<string> } {
  const inLine = new Set([forgeId]);
  const journals = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    const take = (id: string): void => {
      if (inLine.has(id)) return;
      inLine.add(id);
      grew = true;
    };
    for (const run of runs) {
      if (run.journalId !== undefined && inLine.has(run.forgeId) && !journals.has(run.journalId)) {
        journals.add(run.journalId);
        grew = true;
      }
    }
    for (const journalId of journals) {
      for (const part of journalParts.get(journalId) ?? []) take(part);
    }
    for (const run of runs) {
      if (run.journalId !== undefined && journals.has(run.journalId)) take(run.forgeId);
      const linked = run.retryOf;
      if (linked === undefined) continue;
      if (inLine.has(run.forgeId)) take(linked);
      else if (inLine.has(linked)) take(run.forgeId);
    }
  }
  return { inLine, journals };
}
