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
  'deployState',
  'label',
  'name',
  'pipeline',
  'filter',
  'text',
  'cause',
  'again',
  'links',
  'senders',
  'fired',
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
const API_NAMES: ReadonlySet<string> = new Set([
  'apiNames',
  'rules',
  'formulas',
  'lookups',
  'declared',
]);

/**
 * What holds the name of one org or of one user. Neither runs past the end of
 * a sentence: a sentence that opens on one is never told from the middle of
 * another before it.
 */
const ONE_NAME: ReadonlySet<string> = new Set(['org', 'user']);

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What holds a date and its hour, as a machine writes them. */
const INSTANT = 'until';

/** One or several of what a pattern holds, set apart by commas. */
function several(one: string): string {
  return `${one}(?:, ${one})*`;
}

const AN_ID = '(?:[a-z0-9]{15}|[a-z0-9]{18})';

/** An instant as a file keeps it: read whole, it takes no full stop after it. */
const AN_INSTANT = '\\d{4}-\\d\\d-\\d\\dT[\\d:.]+(?:Z|[+-]\\d{4})';

/** What holds one thing of a shape of its own, and no other word, by its name. */
const SHAPED: Readonly<Record<string, string>> = {
  /** Flags of the command line, given in brackets, which hold none. */
  flags: '[^()]+',
  /** A name given in quotes, which holds none. */
  quoted: '[^"]+',
  /** A value given in quotes, which may be blank, and several of them with their quotes. */
  quotedValue: '[^"]*',
  quotedValues: several('"[^"]*"'),
  /** A field with its object before it, as in `Contact.AccountId`. */
  lookup: '\\w+\\.\\w+',
  /** A field, after the lookup it is reached through when there is one, as in `FeedItemId.ParentId`. */
  fieldPath: '\\w+(?:\\.\\w+)*',
  /** The id of one record, and of several, set apart by commas. */
  recordId: AN_ID,
  recordIds: several(AN_ID),
  /** A whole address, which holds no space. */
  url: '[^\\s,]+',
  /** An instant to the minute, as in `2026-12-14 22:15 UTC`, or a day alone. */
  date: '\\d{4}-\\d\\d-\\d\\d(?: \\d\\d:\\d\\d UTC)?',
  /** When a load, or a call of one, went: an instant, as its file keeps it. */
  loadedAt: AN_INSTANT,
  beganAt: AN_INSTANT,
  sentAt: AN_INSTANT,
  /** The bounds of a window of dates, as a statement writes them: in UTC, to the second. */
  windowFrom: '\\d{4}-\\d\\d-\\d\\dT[\\d:]+Z',
  windowTo: '\\d{4}-\\d\\d-\\d\\dT[\\d:]+Z',
  /** The status of an HTTP answer, with its standard words. */
  httpStatus: 'HTTP \\d{3}(?: [a-z ]+)?',
  /** Objects with how many records of each, as in `Case (3), Task (1)`. */
  counted: several('\\w+ \\(\\d+\\)'),
  /** Prices by the currencies they go from and to, as in `4 GBP → USD`, or by their own, as in `2 EUR`. */
  pairs: several('\\d+ \\w+ → \\w+'),
  prices: several('\\d+ \\w+'),
  /** A record type by its API name, its label after it. */
  typeName: '\\w+(?: \\([^)]*\\))?',
  /** An org by its name, before what is said of it in brackets. */
  orgNamed: '[^;()]+?',
};

/** What holds one word: the Id of a Bulk API job, an API name, the code of a currency. */
const ONE_WORD: ReadonlySet<string> = new Set([
  API_NAME,
  'job',
  'parentName',
  'dated',
  'currency',
  'into',
]);

/** What one name of a wording may hold, as a pattern. */
function heldPattern(name: string, bracketed: boolean): string {
  if (bracketed) return '(?: \\(.+?\\))?';
  if (NUMBERS.has(name)) return '\\d+(?:,\\d{3})*';
  if (ONE_NAME.has(name)) return '(?:(?![.:;](?:\\s|$)).)+?';
  if (ONE_WORD.has(name)) return '\\w+';
  if (API_NAMES.has(name)) return several('\\w+');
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

/** What sets a note that opens on its count apart from an org's own words before it. */
const BEFORE_A_COUNT = /[,;] (?=\d)/g;

/**
 * Where the target's own words end in what follows them: they hold commas and
 * brackets as a line does, and stop at the first note a wording recognizes, or
 * with the line.
 */
function endOfTheirWords(text: string, wordings: readonly Wording[]): number {
  for (const { index } of text.matchAll(BEFORE_A_COUNT)) {
    const next = text.slice(index + 2);
    if (readersOf(wordings, {}, NEXT).some(({ opening }) => opening.test(next))) return index;
  }
  return text.length;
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
      after = rest;
      if (reader.wording.said.endsWith('{{refusal}}')) {
        const theirs = `${params['refusal']}${rest}`;
        const end = endOfTheirWords(theirs, wordings);
        params['refusal'] = theirs.slice(0, end);
        after = theirs.slice(end);
      }
      parts.push(...reader.wording.keys.map((key) => ({ key, params })));
      break;
    }
    if (after === undefined) return { parts, asWritten: asItWasWritten(left) };
    left = after;
  }
}

/** What sets a piece of a text apart from the next: a dot or a colon only before a space, for a name may hold one. */
const APART = /^(?:\s|[,;()—]|[.:](?=\s|$))+/;
/** Where a piece may end: before what sets it apart, or with the text. */
const ENDS = '(?=$|\\s*[,;()—]|\\s*[.:](?:\\s|$))';
/** Each place of a text a piece could end at. */
const CUTS = /\s*(?:[,;()—]|[.:](?=\s|$))/g;

/** Where the name of one org or of one user ends at the latest. */
const NAME_ENDS = /[.:;](?:\s|$)/;

/** What a text says, piece by piece. */
export interface TextPieces {
  /**
   * Each piece in order, with what set it apart from the one before: what it
   * says, or its own text where no wording knows it — an org's words, mostly.
   */
  pieces: Array<{ joint: string; said: SyncNoteWords[] | string }>;
  /** What the text ends on after its last piece: its full stop, mostly. */
  end: string;
}

/** What may hold anything between brackets, in a pattern: it closes the brackets it opens before the one that ends it. */
const BRACKETED = /\\\((\(\?<\w+>)\.\+\?\)\\\)/g;
const CLOSING_ITS_OWN = '\\($1(?:[^()]|\\([^()]*\\))+)\\)';
/** What may hold anything between quotes: a quote inside it is followed by a letter, never by what ends a word. */
const QUOTED = /"(\(\?<\w+>)\.\+\?\)"/g;
const HOLDING_ITS_QUOTES = '"$1(?:[^"]|"(?=\\w))+)"';

interface PieceReader {
  wording: Wording;
  lists: Map<string, string>;
  /** The name it ends on, when that may hold anything: only what follows says where it stops. */
  open?: string;
  opening: RegExp;
}

const pieceReaders = new Map<readonly Wording[], PieceReader[]>();
function pieceReadersOf(wordings: readonly Wording[], lists: WordingLists): PieceReader[] {
  let read = pieceReaders.get(wordings);
  if (!read) {
    read = wordings.map((each) => {
      // A reason in brackets a piece may end on closes with them: it runs on to nothing.
      const last = endsOpen(each) ? /\{\{(\w+)\}\}$/.exec(each.said) : null;
      const pattern = last
        ? `${patternOf(each.said.slice(0, last.index), lists, true)}(?<${last[1]}>.+)$`
        : `${patternOf(each.said, lists, true)}${ENDS}`;
      return {
        wording: each,
        lists: listsOf(each.said),
        ...(last ? { open: last[1] } : {}),
        opening: new RegExp(
          `^${pattern.replace(BRACKETED, CLOSING_ITS_OWN).replace(QUOTED, HOLDING_ITS_QUOTES)}`,
          'is',
        ),
      };
    });
    pieceReaders.set(wordings, read);
  }
  return read;
}

/**
 * What a text says piece by piece: its sentences, and the clauses they are
 * made of. What may hold anything ends where the next piece known begins, or
 * with the text, and so does what no wording knows, which is given as it came.
 *
 * @param text - The text as it was written.
 * @param wordings - What each of its pieces may be, the longer of two that begin alike first.
 * @param lists - The lists those wordings hold.
 */
export function piecesIn(
  text: string,
  wordings: readonly Wording[],
  lists: WordingLists = {},
): TextPieces {
  const readers = pieceReadersOf(wordings, lists);
  const pieces: TextPieces['pieces'] = [];
  let left = text.trim();
  for (;;) {
    const joint = APART.exec(left)?.[0] ?? '';
    const next = left.slice(joint.length);
    if (next === '') return { pieces, end: joint.trimEnd() };
    const found = pieceAt(next, readers, lists);
    const length = found?.length ?? whereItStops(next, readers);
    pieces.push({ joint, said: found?.words ?? next.slice(0, length) });
    left = next.slice(length);
  }
}

/** The first piece of a text, and how much of the text it is. */
function pieceAt(
  text: string,
  readers: readonly PieceReader[],
  lists: WordingLists,
): { words: SyncNoteWords[]; length: number } | undefined {
  for (const { wording: each, lists: held, open, opening } of readers) {
    const match = opening.exec(text);
    if (!match) continue;
    const params: Record<string, SyncNoteValue> = {};
    let known = true;
    for (const [name, value] of Object.entries(match.groups ?? {})) {
      if (name.startsWith('_') || name === open) continue;
      const list = held.get(name);
      const said = list === undefined ? undefined : wordsOf(value, lists[list], lists, ITEMS);
      if (list !== undefined && said === undefined) known = false;
      params[name] = said ?? (name === 'count' ? countOf(value) : (value ?? ''));
    }
    if (!known) continue;
    let { length } = match[0];
    if (open !== undefined) {
      const tail = match.groups?.[open] ?? '';
      // What it holds may be one of these pieces: it stops past that one.
      const past = pieceAt(tail, readers, lists)?.length;
      const stop = Math.min(
        whereItStops(tail, readers, past),
        ONE_NAME.has(open) ? (NAME_ENDS.exec(tail)?.index ?? tail.length) : tail.length,
      );
      params[open] = tail.slice(0, stop);
      length -= tail.length - stop;
    }
    return { words: each.keys.map((key) => ({ key, params })), length };
  }
  return undefined;
}

/** Whether a text opens a bracket it does not close: the next one closed is its own. */
const leavesOpen = (text: string): boolean => text.split('(').length > text.split(')').length;

/** Where what may hold anything stops: before the first piece known after it, or with the text. */
function whereItStops(tail: string, readers: readonly PieceReader[], past = 0): number {
  for (const { 0: apart, index } of tail.matchAll(CUTS)) {
    const at = apart === ')' && leavesOpen(tail.slice(0, index)) ? index + 1 : index;
    if (at === 0 || at < past) continue;
    const next = tail.slice(at).replace(APART, '');
    if (next === '') return at;
    if (next !== tail.slice(at) && readers.some(({ opening }) => opening.test(next))) return at;
  }
  return tail.length;
}
