/**
 * Whether a table of wordings holds the texts the sources write.
 *
 * A wording says a part of a line; a text is what one template of the sources
 * holds of it, less or more than a part. It is worded when its words stand
 * together in one wording, or when what its commas, brackets and holes set
 * apart does, piece by piece. The words between two holes are held whole: a
 * sentence changed by one word is not worded any more.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

/** What stands for whatever is put in a text, or held by a wording. */
const HOLE = '\0';
/** What sets two pieces of a text apart. */
const BETWEEN = /, |; |\. |: | — | \(|\)| or | and |\0/g;
/** What a piece begins or ends on that no wording is read by. */
const AROUND = /^[\s\0,;:.()[\]—–\-/'"+%…\d]+|[\s\0,;:.()[\]—–\-/'"+%…\d]+$/g;
/** An API name, a status, a field: no word of a sentence. */
const A_NAME = /^[A-Z]\w*$/;

/** A wording as the texts it recognizes: `[one|many]` in each of its forms, a hole for what it holds. */
function formsOf(wording: string): string[] {
  let forms = [''];
  let from = 0;
  for (const hole of wording.matchAll(/\{\{[^}]+\}\}|\[([^\]]*)\]/g)) {
    const before = wording.slice(from, hole.index);
    from = hole.index + hole[0].length;
    const held = hole[1]?.split('|') ?? [HOLE];
    forms = forms.flatMap((form) => held.map((each) => form + before + each));
  }
  return forms.map((form) => form + wording.slice(from));
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What tells the texts a table of wordings holds.
 *
 * @param wordings - The words of each, as the table writes them.
 * @returns Whether the words of a text, cut where something is put in them,
 *   are all in it.
 */
export function wordedIn(wordings: readonly string[]): (words: readonly string[]) => boolean {
  const table = wordings.flatMap(formsOf).join('\n');
  const known = new Map<string, boolean>();
  const isWorded = (text: string): boolean => {
    const piece = text.replace(AROUND, '');
    if (!/\p{L}/u.test(piece) || A_NAME.test(piece)) return true;
    const told = known.get(piece);
    if (told !== undefined) return told;
    const whole = piece.split(HOLE).map(escaped).join('[^\\n]*?');
    const worded =
      new RegExp(`(?<![\\p{L}\\d])${whole}(?![\\p{L}\\d])`, 'u').test(table) ||
      [...piece.matchAll(BETWEEN)].some(
        ({ 0: { length }, index }) =>
          isWorded(piece.slice(0, index)) && isWorded(piece.slice(index + length)),
      );
    known.set(piece, worded);
    return worded;
  };
  // A line's own mark is read bare, as the table reads it.
  return (words) => isWorded(words.join(HOLE).replace(/^\[([\w-]+)\] /, '$1 '));
}
