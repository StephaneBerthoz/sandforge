/**
 * What a text the run wrote in English says, for a panel to say it in its own
 * language: its wordings recognized one by one, with the counts and the names
 * they hold. The notes of a Sync's simulation are told so, and what its runs
 * and their steps are called.
 */

/** One sentence of a text: the key the panel words it by, and what it says there. */
export interface SyncNoteWords {
  /** The key of its words in the panel's catalogues. */
  key: string;
  /** What it holds: a count, a name, or a list of words said in their turn. */
  params: Readonly<Record<string, SyncNoteValue>>;
}

/** What a sentence holds under one name. */
export type SyncNoteValue = string | number | readonly SyncNoteWords[];

/** One wording the run writes, and the keys the panel words it by, one a sentence. */
export interface Wording {
  keys: readonly string[];
  /**
   * The words as the run writes them: `{{name}}` for what they hold,
   * `{{name?}}` for a reason in brackets they may end on, `{{name:list}}` for
   * a list of its {@link WordingLists}, `{{_}}` for a name said again, `[one|many]` for
   * the two forms of a count.
   */
  said: string;
}

export const wording = (keys: string | readonly string[], said: string): Wording => ({
  keys: typeof keys === 'string' ? [keys] : keys,
  said,
});

/** The lists a wording may hold, by name, each item said by a key of its own. */
export type WordingLists = Readonly<Record<string, readonly Wording[]>>;

/** What separates two items of a list, and what separates two sentences. */
const ITEMS = '(?:; | or )';
const NEXT = ' ';

/**
 * What may hold anything: an org's words, a record type's label, the name a
 * user gave. The other names are of objects and fields, and stop at what
 * separates two items.
 */
const FREE_TEXT: ReadonlySet<string> = new Set([
  'why',
  'refusal',
  'type',
  'label',
  'name',
  'pipeline',
]);
/** What holds a number and nothing else, its thousands apart or not. */
export const NUMBERS: ReadonlySet<string> = new Set([
  'count',
  'number',
  'limit',
  'longest',
  'max',
  'back',
  'done',
  'at',
  'of',
  'failed',
  'muting',
  'asking',
  'minutes',
]);
/** A count a run wrote, its thousands apart or not. */
export const countOf = (text: string): number => Number(text.replaceAll(',', ''));
/** What holds the API name of one object, and no other word. */
const API_NAME = 'apiName';
/** What holds the API names of one or several objects, set apart by commas, and no other word. */
const API_NAMES = 'apiNames';

/**
 * What holds the name of one org or of one user. Neither runs past the end of
 * a sentence: a sentence that opens on one is never told from the middle of
 * another before it.
 */
const ONE_NAME: ReadonlySet<string> = new Set(['org', 'user']);

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The words of a wording as a pattern, its groups named or not. */
function patternOf(said: string, lists: WordingLists, named: boolean): string {
  let pattern = '';
  let from = 0;
  for (const hole of said.matchAll(/\{\{(\w+)(\?)?(?::(\w+))?\}\}|\[([^\]]*)\]/g)) {
    pattern += escaped(said.slice(from, hole.index));
    from = hole.index + hole[0].length;
    const [, name, bracketed, list, forms] = hole;
    if (forms !== undefined) {
      pattern += `(?:${forms.split('|').map(escaped).join('|')})`;
      continue;
    }
    let what = FREE_TEXT.has(name) ? '.+?' : '[^;]+?';
    if (list !== undefined) what = listPattern(lists[list], lists);
    else if (bracketed) what = '(?: \\(.+?\\))?';
    else if (NUMBERS.has(name)) what = '\\d+(?:,\\d{3})*';
    else if (ONE_NAME.has(name)) what = '(?:(?![.:;](?:\\s|$)).)+?';
    else if (name === API_NAME) what = '\\w+';
    else if (name === API_NAMES) what = '\\w+(?:, \\w+)*';
    pattern += named && name !== '_' ? `(?<${name}>${what})` : what;
  }
  return pattern + escaped(said.slice(from));
}

/** One item of a list, or several. */
function listPattern(items: readonly Wording[], lists: WordingLists): string {
  const item = `(?:${items.map(({ said }) => patternOf(said, lists, false)).join('|')})`;
  return `${item}(?:${ITEMS}${item})*`;
}

/** The names a wording holds a list under, with that list. */
function listsOf(said: string): Map<string, string> {
  return new Map(
    [...said.matchAll(/\{\{(\w+):(\w+)\}\}/g)].map(([, name, list]) => [name, list] as const),
  );
}

interface Reader {
  wording: Wording;
  lists: Map<string, string>;
  whole: RegExp;
  /** The same, with what follows it. */
  first: RegExp;
  /** The same, ending a part of a line, with what follows it. */
  opening: RegExp;
}

/** Each list of wordings read once: the results of a simulation read every note of every object. */
const readers = new Map<readonly Wording[], Reader[]>();
function readersOf(wordings: readonly Wording[], lists: WordingLists, between: string): Reader[] {
  let read = readers.get(wordings);
  if (!read) {
    read = wordings.map((each) => {
      const pattern = patternOf(each.said, lists, true);
      return {
        wording: each,
        lists: listsOf(each.said),
        // A list opens its sentence with a capital: no case is told apart.
        whole: new RegExp(`^${pattern}$`, 'is'),
        first: new RegExp(`^${pattern}${between}(?<rest>.+)$`, 'is'),
        opening: new RegExp(`^${pattern}(?=$|\\s*[,;:.()—])(?<rest>.*)$`, 'is'),
      };
    });
    readers.set(wordings, read);
  }
  return read;
}

const BETWEEN_ITEMS = new RegExp(ITEMS);

/** Whether an item may run over the next: a name of it, which is no list, holds what separates two. */
const mayRunOver = ({ lists }: Reader, held: Record<string, string | undefined>): boolean =>
  Object.entries(held).some(([name, value]) => !lists.has(name) && BETWEEN_ITEMS.test(value ?? ''));

/** What `text` says, wording after wording, or nothing when one of them is not known. */
function wordsOf(
  text: string,
  wordings: readonly Wording[],
  lists: WordingLists,
  between: string,
): SyncNoteWords[] | undefined {
  const read = readersOf(wordings, lists, between);
  // The words of an org may run over the item after them: kept for when no other reading is found.
  let runOver: SyncNoteWords[] | undefined;
  for (const part of ['whole', 'first'] as const) {
    for (const reader of read) {
      const match = reader[part].exec(text);
      if (!match) continue;
      const { rest, ...held } = match.groups ?? {};
      const params: Record<string, SyncNoteValue> = {};
      let known = true;
      for (const [name, value] of Object.entries(held)) {
        const list = reader.lists.get(name);
        const said = list === undefined ? undefined : wordsOf(value, lists[list], lists, ITEMS);
        if (list !== undefined && said === undefined) known = false;
        params[name] = said ?? (name === 'count' ? countOf(value) : (value ?? ''));
      }
      if (!known) continue;
      const words = reader.wording.keys.map((key) => ({ key, params }));
      if (part === 'whole') {
        if (between !== ITEMS || !mayRunOver(reader, held)) return words;
        runOver ??= words;
        continue;
      }
      const following = wordsOf(rest, wordings, lists, between);
      if (following) return [...words, ...following];
    }
  }
  return runOver;
}

/**
 * What a text says, sentence by sentence.
 *
 * @param text - The text as it was written.
 * @param wordings - What each of its sentences may be.
 * @param lists - The lists those wordings hold.
 * @returns Its sentences in order, or nothing when a part of it is not known.
 */
export function wordsIn(
  text: string,
  wordings: readonly Wording[],
  lists: WordingLists = {},
): SyncNoteWords[] | undefined {
  return wordsOf(text, wordings, lists, NEXT);
}

/** What sets a part of a line apart from the next, a bracket it opens or closes among them. */
const BETWEEN_PARTS = /^[\s,;:.()—]+/;

/** What a line says after its first words, part by part. */
export interface LineParts {
  /** What each part says, in order. */
  parts: SyncNoteWords[];
  /** What follows the last part known, as it was written: absent when every part is. */
  asWritten?: string;
}

/** The end of a line as it was written, without what set it apart from the part before it. */
function asItWasWritten(text: string): string {
  const bare = text.replace(/^[\s,;:.—]+/, '').trim();
  const opened = bare.split('(').length;
  // The bracket that closes one a part before it opened.
  return bare.endsWith(')') && bare.split(')').length > opened ? bare.slice(0, -1) : bare;
}

/**
 * What a line says part by part — its counts, then its notes, set apart by
 * commas, dashes or brackets — up to the first part no wording recognizes.
 *
 * @param text - The part of the line to read.
 * @param wordings - What each of its parts may be.
 */
export function partsIn(text: string, wordings: readonly Wording[]): LineParts {
  const parts: SyncNoteWords[] = [];
  let left = text;
  for (;;) {
    const next = left.replace(BETWEEN_PARTS, '');
    if (next === '') return { parts };
    let after: string | undefined;
    for (const reader of readersOf(wordings, {}, NEXT)) {
      const match = reader.opening.exec(next);
      if (!match) continue;
      const { rest, ...params } = match.groups ?? {};
      parts.push(...reader.wording.keys.map((key) => ({ key, params })));
      after = rest;
      break;
    }
    if (after === undefined) return { parts, asWritten: asItWasWritten(left) };
    left = after;
  }
}
