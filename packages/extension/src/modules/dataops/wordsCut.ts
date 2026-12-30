/**
 * A word a text cuts in two: by a sign nobody sees, a soft hyphen or a
 * zero-width space a page or a mail program puts in it, by the hyphen of a
 * line's end, "Quor-" then "vath", by the line's end quoted-printable
 * writes, "Quor=" then "vath". Cut so, a name or an address was compared with
 * no value of its record.
 *
 * Pure: a text in, what it reads without its cuts out.
 */

import { PiecesRead, type Change } from './textReading.js';

/**
 * Signs nobody sees: a soft hyphen, a zero-width space, the two joiners, the
 * word joiner, a byte order mark, and the place a rich text lets a word break.
 */
export const UNSEEN_SIGN = String.raw`[\u00ad\u200b-\u200d\u2060\ufeff]`;
const UNSEEN = String.raw`(?:${UNSEEN_SIGN}|<wbr\s*\/?>)+`;

/** A hyphen at the end of a line, the word going on at the start of the next, one a mail quotes too. */
const LINE_HYPHEN = String.raw`(?<=\p{L})[-\u2010\u00ad][ \t]*\r?\n[ \t>]*(?=\p{L})`;

/** The end of a line quoted-printable writes within a word. */
const SOFT_END = String.raw`(?<=[^\s=])=[ \t]*\r?\n(?=\S)`;

const CUT = new RegExp(`${LINE_HYPHEN}|${UNSEEN}|${SOFT_END}`, 'giu');

/** What each of them needs: the text of a record holds none, one time in a hundred. */
const MAY_BE_CUT = /[\u00ad\u200b-\u200d\u2060\ufeff]|[-\u2010=][ \t]*\r?\n|<wbr/i;

/** Whether a text may cut a word: one that does not is not read without its cuts. */
export const mayBeCut = (text: string): boolean => MAY_BE_CUT.test(text);

/** A place a rich text lets a word break, within one: no tag its words are cut at. */
export const isWithinAWord = (text: string, start: number, end: number): boolean =>
  /^<wbr\s*\/?>$/i.test(text.slice(start, end)) &&
  !/(?:^|[\s>]|&nbsp;)$/i.test(text.slice(Math.max(0, start - 6), start)) &&
  /[^\s<]/.test(text.charAt(end));

/** A text without the cuts of its words; undefined where it holds none. */
export function joinedRead(text: string): PiecesRead | undefined {
  if (!mayBeCut(text)) return undefined;
  const pieces = Array.from(text.matchAll(CUT), ({ 0: cut, index }) => ({
    start: index,
    end: index + cut.length,
    reads: '',
  }));
  return pieces.length === 0 ? undefined : new PiecesRead(text, pieces);
}

const overlaps = (one: Change, other: Change): boolean =>
  one.start < other.end && other.start < one.end;

/** Whether some changes, in order, leave no letter nor digit of a stretch of a text. */
function coverAll(text: string, { start, end }: Change, changes: readonly Change[]): boolean {
  let at = start;
  let left = '';
  for (const change of changes) {
    left += text.slice(at, Math.max(at, change.start));
    at = Math.max(at, change.end);
  }
  return !/[\p{L}\p{N}]/u.test(left + text.slice(at, Math.max(at, end)));
}

/**
 * The changes of a text, with those only the words it cuts in two give, read
 * whole, and what stands beside one: "zelmirande Quor-" then "vath", or a last
 * name after the civility it cuts.
 *
 * @param changes - Those of the text as it is, in order.
 * @param read - What it reads without its cuts.
 * @param all - Those of what it reads, in order.
 */
export function withWordsCut(
  text: string,
  changes: readonly Change[],
  read: PiecesRead,
  all: readonly Change[],
): readonly Change[] {
  const written = read.back(all);
  let next = 0;
  /** Whether one of what it reads stands where the text as it is has none, first to last: "M\u200bme Quorvath". */
  const isFree = ({ start, end }: Change): boolean => {
    while (next < changes.length && changes[next].end <= start) next++;
    return next === changes.length || end <= changes[next].start;
  };
  const isOfItsOwn = ({ start, end }: Change, at: number): boolean =>
    read.runsOverACut(start, end) || isFree(written[at]);
  if (!all.some(isOfItsOwn)) return changes;
  const taken = new Set(
    written.filter(
      (change, at) =>
        !coverAll(
          text,
          change,
          changes.filter((other) => overlaps(change, other)),
        ) &&
        (read.runsOverACut(all[at].start, all[at].end) ||
          !changes.some((other) => overlaps(change, other))),
    ),
  );
  const kept = changes.filter((change) => {
    if (![...taken].some((other) => overlaps(change, other))) return true;
    // What it replaced besides is what the text reads there without its cuts.
    for (const other of written) if (overlaps(change, other)) taken.add(other);
    return false;
  });
  return [...kept, ...taken].sort((a, b) => a.start - b.start);
}
