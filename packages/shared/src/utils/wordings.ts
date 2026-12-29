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
const ITEMS = '(?:; |, or |, and | or |, )';
const NEXT = ' ';

/**
 * What may hold anything: an org's words, a record type's label, the name a
 * user gave, a filter, a text of a template, a reason said in its turn, a list
 * of names and figures shown as it came. The other names are of objects and
 * fields, and stop at what separates two items.
 */
const FREE_TEXT: ReadonlySet<string> = new Set([
  'why',
  'refusal',
  'type',
  'label',
  'name',
  'pipeline',
  'filter',
  'text',
  'cause',
  'again',
  'links',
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
/** What holds the API names of objects, fields or rules, set apart by commas, and no other word. */
const API_NAMES: ReadonlySet<string> = new Set(['apiNames', 'rules', 'formulas']);

/**
 * What holds the name of one org or of one user. Neither runs past the end of
 * a sentence: a sentence that opens on one is never told from the middle of
 * another before it.
 */
const ONE_NAME: ReadonlySet<string> = new Set(['org', 'user']);

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What holds the Id of one Bulk API job, and no other word. */
const JOB_ID = 'job';

/** What holds a date and its hour, as a machine writes them. */
const INSTANT = 'until';

const AN_ID = '(?:[a-z0-9]{15}|[a-z0-9]{18})';

/** What holds one thing of a shape of its own, and no other word, by its name. */
const SHAPED: Readonly<Record<string, string>> = {
  /** Flags of the command line, given in brackets, which hold none. */
  flags: '[^()]+',
  /** A name given in quotes, which holds none. */
  quoted: '[^"]+',
  /** A field with its object before it, as in `Contact.AccountId`. */
  lookup: '\\w+\\.\\w+',
  /** The id of one record, and of several, set apart by commas. */
  recordId: AN_ID,
  recordIds: `${AN_ID}(?:, ${AN_ID})*`,
  /** A whole address, which holds no space. */
  url: '[^\\s,]+',
  /** The status of an HTTP answer, with its standard words. */
  httpStatus: 'HTTP \\d{3}(?: [a-z ]+)?',
};

/** What one name of a wording may hold, as a pattern. */
function heldPattern(name: string, bracketed: boolean): string {
  if (bracketed) return '(?: \\(.+?\\))?';
  if (NUMBERS.has(name)) return '\\d+(?:,\\d{3})*';
  if (ONE_NAME.has(name)) return '(?:(?![.:;](?:\\s|$)).)+?';
  if (name === API_NAME || name === JOB_ID) return '\\w+';
  if (API_NAMES.has(name)) return '\\w+(?:, \\w+)*';
  if (name === INSTANT) return '\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z';
  return SHAPED[name] ?? (FREE_TEXT.has(name) ? '.+?' : '[^;]+?');
}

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
    const what =
      list === undefined
        ? heldPattern(name, bracketed !== undefined)
        : listPattern(lists[list], lists);
    pattern += named && name !== '_' ? `(?<${name}>${what})` : what;
  }
  return pattern + escaped(said.slice(from));
}

/** Whether a wording ends on what may hold anything: nothing in it says where that stops. */
function endsOpen({ said }: Wording): boolean {
  const [, name, bracketed] = /\{\{(\w+)(\?)?\}\}$/.exec(said) ?? [];
  return name !== undefined && heldPattern(name, bracketed !== undefined).endsWith('?');
}

/** Whether an item may be any name and nothing else: such a list holds one item, commas and all. */
function holdsAnyName(items: readonly Wording[]): boolean {
  return items.some(({ said }) => /^\{\{\w+\}\}$/.test(said));
}

let onces = 0;
/**
 * One item of a list, or several. Each is read as it first holds, never again
 * another way: a reason in it may hold anything, and a long list that does not
 * hold would else be read in every way its items could be put together.
 */
function listPattern(items: readonly Wording[], lists: WordingLists): string {
  const open = items.some(endsOpen);
  const item = (): string => {
    const any = items.map(({ said }) => patternOf(said, lists, false)).join('|');
    if (open) return `(?:${any})`;
    const name = `_${++onces}`;
    return `(?=(?<${name}>${any}))\\k<${name}>`;
  };
  // Repeated, a line with many commas could be cut in more ways than there is
  // time to try.
  if (holdsAnyName(items)) return item();
  return `${item()}(?:${ITEMS}${item()})*`;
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
  /** Whether it ends where another may follow: an item of a list, or a sentence with its full stop. */
  closed: boolean;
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
        closed: between === ITEMS || each.said.endsWith('.'),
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

/** What `text` says, wording after wording, or nothing when one of them is not known. */
function wordsOf(
  text: string,
  wordings: readonly Wording[],
  lists: WordingLists,
  between: string,
): SyncNoteWords[] | undefined {
  const read = readersOf(wordings, lists, between);
  // One that ends before the others is read so first: a reason, or a date, would else
  // run on to the end of the last sentence said the same way.
  const one = between === ITEMS && holdsAnyName(wordings);
  const tries = [
    { part: 'first', of: one ? [] : read.filter(({ closed }) => closed) },
    { part: 'whole', of: read },
    { part: 'first', of: one ? [] : read.filter(({ closed }) => !closed) },
  ] as const;
  for (const { part, of } of tries) {
    for (const reader of of) {
      const match = reader[part].exec(text);
      if (!match) continue;
      const { rest, ...held } = match.groups ?? {};
      const params: Record<string, SyncNoteValue> = {};
      let known = true;
      for (const [name, value] of Object.entries(held)) {
        if (name.startsWith('_')) continue;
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
