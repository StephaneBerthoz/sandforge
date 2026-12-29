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
]);
/** A count a run wrote, its thousands apart or not. */
export const countOf = (text: string): number => Number(text.replaceAll(',', ''));
/** What holds the API name of one object, and no other word. */
const API_NAME = 'apiName';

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
    else if (name === API_NAME) what = '\\w+';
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
      };
    });
    readers.set(wordings, read);
  }
  return read;
}

/** What `text` says, wording after wording, or nothing when one of them is not known. */
function wordsOf(
  text: string,
  wordings: readonly Wording[],
  lists: WordingLists,
  between: string,
): SyncNoteWords[] | undefined {
  const read = readersOf(wordings, lists, between);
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
      if (part === 'whole') return words;
      const following = wordsOf(rest, wordings, lists, between);
      if (following) return [...words, ...following];
    }
  }
  return undefined;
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
