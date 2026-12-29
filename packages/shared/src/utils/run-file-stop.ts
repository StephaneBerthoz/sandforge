/**
 * The sentences a run its own file stopped is told by, read back into what
 * they name. A run keeps on the disk what it writes in the org, and stops when
 * the disk takes no more of it; why was carried as one English sentence with
 * the disk's code in it, and the pages showed it so in every language.
 */

/** Why a disk took no line of a run's file: no room, no right to write, the file at its largest, or its code alone. */
export type RunFileStopWhy = 'full' | 'denied' | 'tooBig' | 'other';

/** What one such sentence says. */
export type RunFileStopSaid =
  | {
      kind: 'call';
      /** The object of the call that was not sent; absent when the sentence names none. */
      objectApiName?: string;
      /** Its rows, when the sentence counts them. */
      rows?: number;
      why: RunFileStopWhy;
      /** What the disk said, as it said it: its code, else its words. */
      reason: string;
      /** The file or folder it named. */
      path?: string;
    }
  | { kind: 'wayOut' };

/** The codes a disk refuses a line with, by what lifts them. */
const WHY: Readonly<Record<string, RunFileStopWhy>> = {
  ENOSPC: 'full',
  EDQUOT: 'full',
  EACCES: 'denied',
  EPERM: 'denied',
  EROFS: 'denied',
  EFBIG: 'tooBig',
};

/**
 * The sentences, as the extension makes them: a call of a Sync, a Seed or an
 * import, a line of a clone's journal, a call of a Frozen load, and what to do.
 */
const SENTENCES = new RegExp(
  [
    "The run's file could not take the line of a call(?: of (?<object>\\w+))? \\((?<fileWhy>.+?)\\): " +
      'the call was not sent(?:, nor any after it, and the run stopped there)?\\.',
    "The run's journal could not take a line \\((?<journalWhy>.+?)\\): the run stopped there, and " +
      'sent no call after it\\.',
    "The load's journal could not take the line of a call of (?<rows>\\d+) (?<loadObject>\\w+) " +
      'row\\(s\\) \\((?<loadWhy>.+?)\\): the call was not sent, nor any after it, and the load ' +
      'stopped there\\.',
    "(?<wayOut>Free some disk space, or restore the right to write in SandForge's storage folder, " +
      'before you run it again\\.)',
  ].join('|'),
  'gs',
);

/** What a disk said, as the pages name it: by its code, and by the place it names. */
function diskSaid(said: string): { why: RunFileStopWhy; reason: string; path?: string } {
  const code = /^(E[A-Z0-9]{2,})\b/.exec(said)?.[1];
  const path = /'([^']+)'/.exec(said)?.[1];
  return {
    why: (code !== undefined && Object.hasOwn(WHY, code) ? WHY[code] : undefined) ?? 'other',
    reason: code !== undefined && Object.hasOwn(WHY, code) ? code : said,
    ...(path !== undefined ? { path } : {}),
  };
}

/**
 * `text` with each sentence of a run its own file stopped replaced by what
 * `say` makes of it, and everything else left as it came.
 *
 * @param text - The error or the note of a run, as the extension sent it.
 * @param say - The words of a sentence, in the language of the page.
 */
export function withRunFileStops(text: string, say: (said: RunFileStopSaid) => string): string {
  return text.replaceAll(SENTENCES, (...match: unknown[]) => {
    const named = match.at(-1) as Record<string, string | undefined>;
    if (named.wayOut !== undefined) return say({ kind: 'wayOut' });
    const objectApiName = named.object ?? named.loadObject;
    return say({
      kind: 'call',
      ...(objectApiName !== undefined ? { objectApiName } : {}),
      ...(named.rows !== undefined ? { rows: Number(named.rows) } : {}),
      ...diskSaid(named.fileWhy ?? named.journalWhy ?? named.loadWhy ?? ''),
    });
  });
}

/** Whether `text` says that a run stopped because its own file took no more lines. */
export function saysRunFileStop(text: string): boolean {
  let stopped = false;
  withRunFileStops(text, (said) => {
    stopped ||= said.kind === 'call';
    return '';
  });
  return stopped;
}
