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
const BETWEEN = /, or |, and |, |; |\. |: | — | \(|\)| or | and |\0/g;
/** What a piece begins or ends on that no wording is read by. */
const AROUND = /^[\s\0,;:.()[\]—–\-/'"+%…\d]+|[\s\0,;:.()[\]—–\-/'"+%…\d]+$/g;
/** An API name, a status, a field: no word of a sentence. */
const A_NAME = /^[A-Z]\w*$/;
/** A field a text names itself, `OwnerId` or `IsPersonAccount=true`: a wording holds it under a name. */
const A_FIELD = /(?<![\w.])[A-Z][a-z]+[A-Z]\w*(?:=\w+)?/g;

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

/** What a pattern takes and does not write itself: a class, an escape of one, any character. */
const HELD = /^(?:\\[dDwWsSk](?:<\w+>)?|\[(?:\\.|[^\]])*\]|\.)/;
/** What says how often the part before it may come. */
const OFTEN = /^(?:[*+?]|\{\d+(?:,\d*)?\})\??/;
/** What opens a group: named or not, or one that takes nothing of the text. */
const OPENS = /^\((?:\?(?:(?<looks>[=!]|<[=!])|:|<\w+>))?/;

/** A pattern as the texts it recognizes, each of its choices in turn, a hole for what it takes. */
function formsOfPattern({ source }: RegExp): string[] {
  let left = source;
  const take = (many: number): string => {
    const taken = left.slice(0, many);
    left = left.slice(many);
    return taken;
  };
  const either = (): string[] => {
    const forms = inOrder();
    while (left.startsWith('|')) {
      take(1);
      forms.push(...inOrder());
    }
    return forms;
  };
  const inOrder = (): string[] => {
    let forms = [''];
    while (left !== '' && !left.startsWith('|') && !left.startsWith(')')) {
      const one = part();
      const often = OFTEN.exec(left)?.[0] ?? '';
      take(often.length);
      const each = /^(?:\?|\*|\{0)/.test(often) ? [...one, ''] : one;
      forms = forms.flatMap((form) => [...new Set(each)].map((next) => form + next));
    }
    return forms;
  };
  const part = (): string[] => {
    const opened = OPENS.exec(left);
    if (opened) {
      take(opened[0].length);
      const forms = either();
      take(1);
      return opened.groups?.['looks'] === undefined ? forms : [''];
    }
    const held = HELD.exec(left)?.[0];
    if (held !== undefined) {
      take(held.length);
      return [HOLE];
    }
    const written = take(left.startsWith('\\') ? 2 : 1);
    return written === '^' || written === '$' ? [''] : [written.slice(-1)];
  };
  return either();
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What tells the texts a table of wordings holds.
 *
 * @param wordings - The words of each, as the table writes them: with what they
 *   hold between braces, or as the pattern the table reads them by.
 * @returns Whether the words of a text, cut where something is put in them,
 *   are all in it.
 */
export function wordedIn(
  wordings: ReadonlyArray<string | RegExp>,
): (words: readonly string[]) => boolean {
  const table = wordings
    .flatMap((each) => (typeof each === 'string' ? formsOf(each) : formsOfPattern(each)))
    .join('\n');
  const known = new Map<string, boolean>();
  const isHeld = (piece: string): boolean => {
    const words = piece.split(HOLE).map(escaped).join('[^\\n]*?');
    return new RegExp(`(?<![\\p{L}\\d])${words}(?![\\p{L}\\d])`, 'u').test(table);
  };
  const isWorded = (text: string): boolean => {
    const piece = text.replace(AROUND, '');
    if (!/\p{L}/u.test(piece) || A_NAME.test(piece)) return true;
    const told = known.get(piece);
    if (told !== undefined) return told;
    const worded =
      isHeld(piece) ||
      (piece.replace(A_FIELD, HOLE) !== piece && isWorded(piece.replace(A_FIELD, HOLE))) ||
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
