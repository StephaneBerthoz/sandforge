/**
 * The addresses and the numbers of a text whose tags may cut them: "<b>06
 * 12</b> 34 56 78", in a field its API name gives to a phone, reached its
 * person in the target, and no verification counted it.
 *
 * What stands whole between two tags is read there, as the text writes it. One
 * a tag cuts is read without it, unless it holds two of those, "<b>01 23 45 67
 * 89</b> 06 12 34 56 78", or runs into one with nothing between them,
 * "<b>Ref 12</b>0612345678". A block, a cell and a line break end a line, and
 * no number nor address goes on over one.
 *
 * Pure: a text in, what it holds or the text rewritten out.
 */

import { isWithinALine, tagsOf } from '../../dataops/pageTags.js';
import { changed, countUpTo, PiecesRead, type Change } from '../../dataops/textReading.js';

/** An address or a number of a text: how it reads, and where each of its parts stands between the tags. */
interface Held {
  reads: string;
  parts: Array<{ start: number; end: number }>;
}

/** What stands in a stretch of a text, by a pattern of an address or of a number. */
function matchesIn(text: string, pattern: RegExp): Array<{ start: number; end: number }> {
  return Array.from(text.matchAll(pattern), ({ 0: found, index }) => ({
    start: index,
    end: index + found.length,
  }));
}

const startOf = ({ parts }: Held): number => parts[0]!.start;
const endOf = ({ parts }: Held): number => parts.at(-1)!.end;

/** The parts of a stretch of a text between its tags. */
function partsOf(
  tags: ReadonlyArray<{ index: number; found: string }>,
  start: number,
  end: number,
): Held['parts'] {
  const parts: Held['parts'] = [];
  let at = start;
  for (let next = countUpTo(tags, ({ index }) => index <= start); next < tags.length; next++) {
    const { index, found } = tags[next]!;
    if (index >= end) break;
    if (index > at) parts.push({ start: at, end: index });
    at = index + found.length;
  }
  return at < end ? [...parts, { start: at, end }] : parts;
}

/** Whether one that stands whole between two tags has a letter or a digit right past one of them. */
function runsInto(text: string, whole: Held, parts: Held['parts']): boolean {
  const at = parts.findIndex(({ start, end }) => start <= startOf(whole) && endOf(whole) <= end);
  const [part, before, after] = [parts[at], parts[at - 1], parts[at + 1]];
  const isOfAWord = (place: number): boolean => /[\p{L}\p{N}]/u.test(text.charAt(place));
  return (
    (before !== undefined && part?.start === startOf(whole) && isOfAWord(before.end - 1)) ||
    (after !== undefined && part?.end === endOf(whole) && isOfAWord(after.start))
  );
}

/** What a text holds, in order, none over another. */
function heldIn(text: string, pattern: RegExp): Held[] {
  const asWritten = matchesIn(text, pattern).map(({ start, end }): Held => ({
    reads: text.slice(start, end),
    parts: [{ start, end }],
  }));
  const tags = tagsOf(text, true);
  if (!tags.some(({ found }) => isWithinALine(found, true))) return asWritten;
  const read = new PiecesRead(
    text,
    tags.map(({ index, found }) => ({
      start: index,
      end: index + found.length,
      reads: isWithinALine(found, true) ? '' : '\n\n\n',
    })),
  );
  const over = matchesIn(read.text, pattern).flatMap((match): Held[] => {
    const [start, end] = [read.startOf(match.start), read.endOf(match.end)];
    const parts = partsOf(tags, start, end);
    if (parts.length < 2) return [];
    const from = countUpTo(asWritten, (each) => endOf(each) <= start);
    const whole = asWritten.slice(from, from + 2).filter((each) => startOf(each) < end);
    if (whole.length > 1 || (whole[0] && runsInto(text, whole[0], parts))) return [];
    return [{ reads: read.text.slice(match.start, match.end), parts }];
  });
  if (over.length === 0) return asWritten;
  const alone = asWritten.filter((each) => {
    const other = over[countUpTo(over, (one) => endOf(one) <= startOf(each))];
    return other === undefined || startOf(other) >= endOf(each);
  });
  return [...alone, ...over].sort((a, b) => startOf(a) - startOf(b));
}

/** The addresses or the numbers a text holds, as they read. */
export const readOverTags = (text: string, pattern: RegExp): string[] =>
  heldIn(text, pattern).map(({ reads }) => reads);

/**
 * A text with each of its addresses or of its numbers replaced: in the first
 * of its parts where a tag cuts it, and nothing in the others.
 *
 * @param written - What takes the place of one, by how it reads; itself, for one that stays.
 */
export function writtenOverTags(
  text: string,
  pattern: RegExp,
  written: (reads: string) => string,
): string {
  const changes = heldIn(text, pattern).flatMap(({ reads, parts }): Change[] => {
    const replacement = written(reads);
    if (replacement === reads) return [];
    return parts.map((part, at) => ({ ...part, replacement: at === 0 ? replacement : '' }));
  });
  return changed(text, changes);
}
