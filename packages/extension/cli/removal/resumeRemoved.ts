/**
 * Whether a removal took records of the run `--resume` is given: taken up,
 * the run counts them as in the target and writes what is left under them.
 */

import { readFileSync } from 'node:fs';
import type { ForgeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import {
  journalRemovalPlan,
  readEarlierRemovals,
  removalsPath,
} from '../../src/modules/forge/cloneRunRemovals.js';
import { typedWord } from '../invocation.js';

/** The run a removals file says it is of; empty when it does not say, which `readEarlierRemovals` refuses. */
function runNamedIn(text: string): string {
  try {
    const run = (JSON.parse(text) as { run?: unknown } | null)?.run;
    return typeof run === 'string' ? run : '';
  } catch {
    return '';
  }
}

/**
 * Why the run the journal at `journalPath` keeps is not taken up once a
 * removal took records of it; nothing when none did. The file beside a
 * journal is of that journal's run, whatever run it names: the records its
 * Bulk API jobs are found to have written since change the name
 * (`runKey`). A file that cannot be read says nothing of what was taken, and
 * refuses the resume too.
 */
export async function resumeRemovedRefusal(
  journals: Pick<ForgeRunJournal, 'readAt'>,
  journalPath: string,
): Promise<{ code: string; message: string } | undefined> {
  const refused = (why: string): { code: string; message: string } => ({
    code: 'RESUME_UNAVAILABLE',
    message: `--resume ${journalPath}: ${why} Nothing was written.`,
  });
  const file = removalsPath(journalPath);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return undefined;
    return refused(
      `what a removal deleted of the run cannot be read, in ${file} ` +
        `(${err instanceof Error ? err.message : String(err)}).`,
    );
  }
  const kept = readEarlierRemovals(text, runNamedIn(text));
  if ('refusal' in kept) return refused(`${file} ${kept.refusal}`);
  // Kept from the first record a removal takes: without it, none was.
  if (!kept.earlier?.removalLeft) return undefined;
  const left = new Set(kept.earlier.removalLeft.map((id) => id.slice(0, 15)));
  const read = await journals.readAt(journalPath, 'all');
  const created = read ? journalRemovalPlan(read).flatMap((object) => object.ids) : [];
  if (read && created.every((id) => left.has(id.slice(0, 15)))) return undefined;
  const last = kept.earlier.removalSpans.at(-1)?.last;
  return refused(
    `a removal deleted records this run had created${last ? ` (it ended ${last})` : ''}, and the ` +
      'records the run had still to write may belong under them. ' +
      (left.size > 0
        ? `Delete what is left of the run with --remove ${typedWord(journalPath)}, then clone again `
        : 'Clone again ') +
      'without --resume, which writes them all.',
  );
}
