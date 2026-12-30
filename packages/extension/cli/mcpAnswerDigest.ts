/**
 * What a call of the MCP server answers, held to what an agent's context
 * takes, and the rest of it read a slice at a time (`answer_read`).
 *
 * A call answered the script's whole JSON and its whole stderr, the JSON
 * twice: as text, then as structured content. The dry run of a clone of the
 * whole of a test org was 100 kB of JSON, 93 kB of it the objects it leaves
 * out; that of one record on a real org 350 kB, after 166 kB of lines. A
 * client cuts such an answer where it likes, or refuses it: the question a
 * plan asks, the refusals a real run would meet and what it costs were in it
 * somewhere, and "a dry run, shown, then confirm" rested on an answer the
 * agent could not read.
 *
 * So an answer past {@link TEXT_BUDGET} bytes of text or
 * {@link STRUCTURED_BUDGET} bytes of JSON is answered cut, by
 * {@link digestAnswer}, a pure function. Every list past its first items
 * reads `{count, first, truncated: true}`, the same number of first items for
 * every list, the most that fit; an object of more keys than a record holds,
 * and a long string, read the same way. The lines keep their start, their
 * end and each line that names a refusal, a question, the journal, a
 * checkpoint or a cost, a line in place of each stretch left out. What
 * decides the next call is never cut ({@link KEPT_WHOLE}). The whole answer
 * is kept on this machine a day at least (`mcpRuns.ts`), and the cut one names it
 * under `cut`, with the paths cut, which `answer_read` reads.
 *
 * The revision of the protocol this server follows (2026-07-28, "Structured
 * Content") says a tool that returns structured content SHOULD also return
 * the serialized JSON in a TextContent block, for backwards compatibility:
 * the answer keeps both forms, each of them cut.
 */

import { z } from 'zod';
import { RUN_HANDLE, answerIsKept, keepAnswer, readAnswer, type AnswerKept } from './mcpRuns.js';
import { keptWithoutValues } from './withoutRecordValues.js';

// ─── Both forms ──────────────────────────────────────────────────────────────

/** A `tools/call` result, before the revision's fields are put on it. */
export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
  isError: boolean;
}

/** A result of lines and of what they say as JSON, the JSON following the lines. */
export function answered(
  lines: readonly string[],
  structured: Record<string, unknown>,
  isError: boolean,
): ToolResult {
  return {
    content: [
      { type: 'text', text: lines.join('\n') },
      { type: 'text', text: JSON.stringify(structured) },
    ],
    structuredContent: structured,
    isError,
  };
}

// ─── The budget ──────────────────────────────────────────────────────────────

/** The most bytes of text an answer gives: its lines, and what says it is cut. */
export const TEXT_BUDGET = 12_000;

/** The most bytes of JSON its structured content makes, given again as its second text. */
export const STRUCTURED_BUDGET = 16_000;

/** The budget, as the server's instructions and its help say it. */
export const BUDGET_WORDS = `${TEXT_BUDGET / 1000} kB of text or ${STRUCTURED_BUDGET / 1000} kB of JSON`;

/**
 * What an answer cut says when it still passes the budget: what is never cut
 * — refusals, a question, costs —, or objects of no more keys than a record
 * holds inside one another, hold more than it.
 */
const PAST_WORDS = `Cut as far as it goes, it still passes ${BUDGET_WORDS}: what is never cut holds more.`;

/** What the text keeps free for the lines that say the answer is cut, and where the rest is. */
const NOTE_ROOM = 1_600;

/** The longest line kept whole, in characters: a refusal's line and a question are kept whole whatever their length. */
const LINE_MOST = 2_000;

/** The longest string of the structured content kept whole, in characters. */
const STRING_MOST = 1_000;

/** The most keys an object holds before it reads as a list, keyed: cut as a list is. */
const KEYS_MOST = 50;

/**
 * The first items each list keeps when what is never cut passes the budget
 * alone: emptying the lists would not bring the answer under it, and would
 * leave them saying nothing of what they hold.
 */
const FIRST_LEAST = 1;

/**
 * The items past the first ones that hold a refusal a list shows under
 * `also`: past them, their count. Every item of a list of 2 000 refused
 * records was shown, and the answer cut was longer than the whole.
 */
const ALSO_MOST = 10;

/** The paths cut that `cut.at` names, and that the text names. */
const CUTS_NAMED = 12;
const CUTS_SAID = 3;

/** The longest path the text names, in characters. */
const PATH_SAID_MOST = 160;

/**
 * The keys whose value is never cut, wherever they are: what a run would be
 * refused for and with which code — a removal's preview, a pipeline's plan
 * and Autopilot's write gate say them under `refusals` and `refusalCodes` —,
 * the question a plan asks, what the target did after a run, what a run
 * costs — API requests, storage, emails —, and the journal a run is taken up
 * or back from. A total (`totalRows`, `failedCount`) is a number, which
 * nothing cuts; a checkpoint's id, name and path are strings, cut only past
 * {@link STRING_MOST} characters.
 */
export const KEPT_WHOLE: ReadonlySet<string> = new Set([
  'refused',
  'refusal',
  'refusals',
  'refusalCodes',
  'alsoRefused',
  'wouldBeRefused',
  'wouldBeRefusedCodes',
  'emailsRefused',
  'question',
  'orgReaction',
  'apiRequests',
  'requests',
  'storage',
  'storageBytes',
  'storageMB',
  'emails',
  'emailsUncounted',
  'bulkBatches',
  'journal',
  'part',
]);

/** What the server itself says beside a script's answer, kept whole: its code, a plan, a run, the cut. */
const KEPT_WHOLE_ON_TOP: ReadonlySet<string> = new Set([
  'exitCode',
  'plan',
  'run',
  'running',
  'cut',
]);

/**
 * The keys of a refusal, whose value says one: words, a code, a list of
 * them, a flag set or a count past 0. With them `reasons`, the org's words
 * for what it refused: a pass of `empty_run` says a delete the org refused
 * as `refused: 1` and the reason it gave; and `failed`, `failedCount`, which
 * a write counts the records the org refused under: an object with 3 of them,
 * in the middle of 200, was left out of the answer cut.
 */
const REFUSAL_KEYS: ReadonlySet<string> = new Set([
  'refused',
  'refusal',
  'refusals',
  'refusalCodes',
  'alsoRefused',
  'wouldBeRefused',
  'wouldBeRefusedCodes',
  'emailsRefused',
  'reasons',
  'failed',
  'failedCount',
]);

/** A key that reads as a total, kept among the entries of an object cut. */
const TOTAL_KEY = /^total|Count$|^count$/;

/**
 * The lines of the text kept wherever they are: the line a call ran and its
 * exit, a refusal, a question, the journal, a checkpoint, the API requests,
 * the storage and the emails a run takes, and what the target did after it.
 */
const DECISIVE_LINES: readonly RegExp[] = [
  /^ran: /,
  /^exit -?\d+: /,
  /\brefused\b/i,
  /\?\s*$/,
  /\bjournal\b/i,
  /\bcheckpoint\b/i,
  /\bAPI requests?\b/i,
  /\bstorage\b/i,
  /\bemails?\b.*\b(?:left|today|daily|per day|limit)\b/i,
  /^\s*after the run\b|target's automation/i,
];

/** The lines kept whole whatever their length: a refusal with its code, and a question. */
const WHOLE_LINES: readonly RegExp[] = [/\brefused \([A-Z][A-Z0-9_]*\)/, /\?\s*$/];

// ─── The cut ─────────────────────────────────────────────────────────────────

/** A part of the structured content cut, as `cut.at` names it. */
export interface CutAt {
  /** Where it is in the whole answer's structured content: a JSON Pointer, as `answer_read` takes it. */
  path: string;
  /** Its items, entries or characters in the whole answer. */
  count: number;
  /** How many of them the cut answer shows. */
  shown: number;
  of: 'items' | 'entries' | 'characters';
}

/** Where the whole of an answer is kept, or why it could not be. */
export type WholeKept = { answer: string; file: string } | { unkept: string };

const bytesOf = (text: string): number => Buffer.byteLength(text, 'utf8');

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A key as a JSON Pointer writes it (RFC 6901). */
const token = (key: string): string => key.replace(/~/g, '~0').replace(/\//g, '~1');

/** Whether a value says a refusal: words, a code, a list of them, a flag set, or a count past 0. */
function saysRefusal(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (isObject(value)) return typeof value.code === 'string';
  if (typeof value === 'number') return value > 0;
  return value === true || (typeof value === 'string' && value !== '');
}

/** Whether a refusal is said under `key`, one of {@link REFUSAL_KEYS}. */
const saysOneUnder = (key: string, value: unknown): boolean =>
  REFUSAL_KEYS.has(key) && saysRefusal(value);

/** Whether a value holds a refusal anywhere in it, as {@link REFUSAL_KEYS} say one. */
function holdsRefusal(value: unknown, depth = 0): boolean {
  if (depth > 16 || typeof value !== 'object' || value === null) return false;
  if (Array.isArray(value)) return value.some((each) => holdsRefusal(each, depth + 1));
  return Object.entries(value).some(
    ([key, each]) => saysOneUnder(key, each) || holdsRefusal(each, depth + 1),
  );
}

/** How a value is cut: the first items each list keeps, and the cuts made. */
interface Walk {
  most: number;
  cuts: CutAt[];
}

/** A value cut as {@link digestAnswer} cuts one, at `path` in the whole. */
function cutValue(value: unknown, path: string, walk: Walk): unknown {
  if (typeof value === 'string') {
    if (value.length <= STRING_MOST) return value;
    walk.cuts.push({ path, count: value.length, shown: STRING_MOST, of: 'characters' });
    return { count: value.length, first: value.slice(0, STRING_MOST), truncated: true };
  }
  if (Array.isArray(value)) {
    const item = (each: unknown, at: number) => cutValue(each, `${path}/${at}`, walk);
    if (value.length <= walk.most) return value.map(item);
    const first = value.slice(0, walk.most).map(item);
    // A refusal past the first items is shown too, by where it is: a few of
    // them, then their count.
    const refused = value.flatMap((each, at) =>
      at >= walk.most && holdsRefusal(each) ? [at] : [],
    );
    const also = refused.slice(0, ALSO_MOST).map((at) => ({ at, item: item(value[at], at) }));
    walk.cuts.push({
      path,
      count: value.length,
      shown: first.length + also.length,
      of: 'items',
    });
    return {
      count: value.length,
      first,
      truncated: true,
      ...(refused.length > ALSO_MOST
        ? { also: { count: refused.length, first: also, truncated: true } }
        : also.length > 0
          ? { also }
          : {}),
    };
  }
  if (isObject(value)) {
    const entries = Object.entries(value);
    const entry = ([key, each]: [string, unknown]): [string, unknown] => [
      key,
      KEPT_WHOLE.has(key) ? each : cutValue(each, `${path}/${token(key)}`, walk),
    ];
    if (entries.length <= Math.max(walk.most, KEYS_MOST)) {
      return Object.fromEntries(entries.map(entry));
    }
    const shown = entries.filter(
      ([key, each], at) =>
        at < walk.most ||
        KEPT_WHOLE.has(key) ||
        TOTAL_KEY.test(key) ||
        saysOneUnder(key, each) ||
        holdsRefusal(each),
    );
    walk.cuts.push({ path, count: entries.length, shown: shown.length, of: 'entries' });
    return {
      count: entries.length,
      first: Object.fromEntries(shown.map(entry)),
      truncated: true,
    };
  }
  return value;
}

/** The most items a list or an object holds anywhere in a value, but in what is kept whole. */
function widest(value: unknown): number {
  if (Array.isArray(value))
    return value.reduce<number>((most, each) => Math.max(most, widest(each)), value.length);
  if (!isObject(value)) return 0;
  return Object.entries(value).reduce<number>(
    (most, [key, each]) => (KEPT_WHOLE.has(key) ? most : Math.max(most, widest(each))),
    Object.keys(value).length,
  );
}

/**
 * The most first items every list may keep, `top` at most, for `fits` to
 * hold, found by halves: the more each list keeps, the longer the JSON. When
 * nothing fits, `least`.
 */
function mostThatFits(top: number, fits: (most: number) => boolean, least = 0): number {
  if (fits(top)) return top;
  if (!fits(0)) return Math.min(least, top);
  let low = 0;
  let high = top;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid;
  }
  return low;
}

/** The parts cut, those that leave out the most first. */
function namedCuts(cuts: readonly CutAt[]): CutAt[] {
  return [...cuts]
    .sort((a, b) => b.count - b.shown - (a.count - a.shown) || a.path.localeCompare(b.path))
    .slice(0, CUTS_NAMED);
}

/** The structured content cut, each list keeping `most` first items: what the server said kept whole. */
function cutStructured(
  structured: Record<string, unknown>,
  most: number,
): { cut: Record<string, unknown>; cuts: CutAt[] } {
  const walk: Walk = { most, cuts: [] };
  const cut = Object.fromEntries(
    Object.entries(structured).map(([key, value]) => [
      key,
      KEPT_WHOLE_ON_TOP.has(key) || KEPT_WHOLE.has(key)
        ? value
        : cutValue(value, `/${token(key)}`, walk),
    ]),
  );
  return { cut, cuts: walk.cuts };
}

/** The lines of a text cut to `room` bytes, and how many it had and shows; nothing cut, the lines as they are. */
function cutLines(
  text: string,
  room: number,
  kept: WholeKept,
): { lines: string[]; said?: { count: number; shown: number; shortened?: number } } {
  const lines = text.split('\n');
  const keepWhole = (line: string) => WHOLE_LINES.some((re) => re.test(line));
  let shortened = 0;
  const capped = lines.map((line) => {
    if (line.length <= LINE_MOST || keepWhole(line)) return line;
    shortened++;
    return `${line.slice(0, LINE_MOST)} […${line.length - LINE_MOST} characters left out]`;
  });
  const count = lines.length;
  const short = shortened > 0 ? { shortened } : {};
  if (bytesOf(capped.join('\n')) <= room) {
    return { lines: capped, ...(shortened > 0 ? { said: { count, shown: count, ...short } } : {}) };
  }
  const size = capped.map((line) => bytesOf(line) + 1);
  const marker = (from: number, to: number) =>
    `[… ${to - from} lines left out` +
    ('answer' in kept
      ? `: answer_read with path "lines", offset ${from} and limit ${to - from} gives them]`
      : ']');
  // The lines kept, each stretch left out between them a line of its own.
  const linesOf = (keep: readonly boolean[]): string[] => {
    const out: string[] = [];
    let gap: number | undefined;
    for (let at = 0; at <= count; at++) {
      if (at < count && !keep[at]) {
        gap ??= at;
        continue;
      }
      if (gap !== undefined) out.push(marker(gap, at));
      gap = undefined;
      if (at < count) out.push(capped[at] ?? '');
    }
    return out;
  };
  const fits = (keep: readonly boolean[]) => bytesOf(linesOf(keep).join('\n')) <= room;
  // Scattered, the lines kept wherever they are and those that stand for each
  // stretch between them took three times the room, a refusal counted on one
  // line of twelve: past the room, only the refusals by their code and the
  // questions stay sure of a place.
  const decisive = capped.map((line) => DECISIVE_LINES.some((re) => re.test(line)));
  const always = fits(decisive) ? decisive : capped.map((line) => keepWhole(line));
  const build = (share: number): boolean[] => {
    const keep = [...always];
    let tail = Math.floor(share * 0.6);
    for (let at = count - 1; at >= 0 && tail >= (size[at] ?? 0); at--) {
      if (!keep[at]) tail -= size[at] ?? 0;
      keep[at] = true;
    }
    let head = share - Math.floor(share * 0.6);
    for (let at = 0; at < count && head >= (size[at] ?? 0); at++) {
      if (!keep[at]) head -= size[at] ?? 0;
      keep[at] = true;
    }
    return keep;
  };
  const out = linesOf(build(mostThatFits(room, (share) => fits(build(share)))));
  const shown = out.filter((line) => !/^\[… \d+ lines left out/.test(line)).length;
  return { lines: out, said: { count, shown, ...short } };
}

/** A path as the text names it, held to a length. */
const pathSaid = (path: string): string =>
  path.length <= PATH_SAID_MOST ? path : `${path.slice(0, PATH_SAID_MOST)}…`;

/** The lines that say the answer is cut, where its whole is, and how `answer_read` reads the rest. */
function noteLines(
  kept: WholeKept,
  bytes: number,
  lines: { count: number; shown: number } | undefined,
  cuts: readonly CutAt[],
  rehearsed: boolean,
  past: boolean,
): string[] {
  const listed = namedCuts(cuts);
  const still = past ? [PAST_WORDS] : [];
  if (!('answer' in kept)) {
    return [
      `This answer is cut to fit an agent's context, each part cut reading {count, first, ` +
        `truncated: true}, and its whole, ${bytes} bytes, could not be kept on this machine ` +
        `(${kept.unkept}): what is cut is said nowhere else.` +
        (rehearsed ? ' Its line, a dry run, says it whole run again on a terminal.' : ''),
      ...still,
    ];
  }
  const paths = [
    ...(lines !== undefined ? [`"lines" the ${lines.count} lines of this text`] : []),
    ...listed
      .slice(0, CUTS_SAID)
      .map((each) => `"${pathSaid(each.path)}" its ${each.count} ${each.of}, ${each.shown} shown`),
  ];
  const others = cuts.length - Math.min(listed.length, CUTS_SAID);
  return [
    `This answer is cut to fit an agent's context, each part cut reading {count, first, ` +
      `truncated: true}: its whole, ${bytes} bytes, is kept on this machine a day at least, in ` +
      `${kept.file}.`,
    `answer_read with answer "${kept.answer}" gives the rest a slice at a time, by path, ` +
      `offset and limit: ${paths.join('; ')}` +
      (others > 0 ? `; cut.at in the structured content names ${others} more` : '') +
      '.',
    ...still,
  ];
}

/** Whether an answer fits an agent's context as it is. */
export function fitsWhole(answer: ToolResult): boolean {
  return (
    bytesOf(answer.content[0]?.text ?? '') <= TEXT_BUDGET &&
    bytesOf(JSON.stringify(answer.structuredContent)) <= STRUCTURED_BUDGET
  );
}

/**
 * An answer cut to fit an agent's context — {@link TEXT_BUDGET} bytes of
 * text, {@link STRUCTURED_BUDGET} of JSON —, saying where its whole is
 * (`kept`) and what of it is cut. Pure: the same answer gives the same cut,
 * and the answer given is left as it was. What {@link KEPT_WHOLE} names is
 * never cut, even past the budget.
 */
export function digestAnswer(answer: ToolResult, kept: WholeKept): ToolResult {
  const text = answer.content[0]?.text ?? '';
  const structured = answer.structuredContent;
  const bytes = bytesOf(text) + bytesOf(JSON.stringify(structured));
  const { lines, said } = cutLines(text, TEXT_BUDGET - NOTE_ROOM, kept);
  const made = (most: number) => {
    const { cut, cuts } = cutStructured(structured, most);
    const at = namedCuts(cuts);
    return {
      cuts,
      structured: {
        ...cut,
        cut: {
          ...('answer' in kept
            ? { answer: kept.answer, file: kept.file }
            : { unkept: kept.unkept }),
          bytes,
          ...(said !== undefined ? { lines: said } : {}),
          at,
          ...(cuts.length > at.length ? { more: cuts.length - at.length } : {}),
        },
      },
    };
  };
  const most = mostThatFits(
    widest(structured),
    (each) => bytesOf(JSON.stringify(made(each).structured)) <= STRUCTURED_BUDGET,
    FIRST_LEAST,
  );
  const { cuts, structured: cut } = made(most);
  // Only a line that writes nothing is one to run again for what is lost.
  const rehearsed = /^ran: [^\n]* --(?:dry-run|preview)(?=[\s\n]|$)/.test(text);
  const noted = (past: boolean) =>
    answered(
      [...lines, '', ...noteLines(kept, bytes, said, cuts, rehearsed, past)],
      cut,
      answer.isError,
    );
  const digest = noted(false);
  return fitsWhole(digest) ? digest : noted(true);
}

/** Where `boundedAnswer` keeps a whole answer, and what it says it was. */
export interface Keeping {
  /** The runs folder (`runsDirOf` the journal folder). */
  dir: string;
  /** The handle of the call, which names the answer. */
  handle: string;
  /** The tool the call was of. */
  tool: string;
  /** This machine's clock, which dates what is kept. */
  now: () => Date;
  log: (line: string) => void;
}

/**
 * An answer as an agent's context takes it: as it is when it fits; else its
 * whole kept on this machine and the answer cut, naming where. A whole that
 * cannot be kept is said lost in the answer, which is cut all the same.
 */
export async function boundedAnswer(answer: ToolResult, keeping: Keeping): Promise<ToolResult> {
  try {
    return await cutAndKept(answer, keeping);
  } catch (err: unknown) {
    // A run's answer is never lost to its cut: given whole, as before there was one.
    keeping.log(
      `sandforge mcp: the answer of ${keeping.tool} (${keeping.handle}) is given whole: it could ` +
        `not be cut to fit an agent's context: ${err instanceof Error ? err.message : String(err)}`,
    );
    return answer;
  }
}

/** See {@link boundedAnswer}. */
async function cutAndKept(answer: ToolResult, keeping: Keeping): Promise<ToolResult> {
  if (fitsWhole(answer)) return answer;
  const { dir, handle, tool } = keeping;
  let kept: WholeKept;
  try {
    const file = await keepAnswer(dir, {
      answer: handle,
      tool,
      keptAt: keeping.now().toISOString(),
      text: answer.content[0]?.text ?? '',
      structuredContent: answer.structuredContent,
      isError: answer.isError,
    });
    kept = { answer: handle, file };
  } catch (err: unknown) {
    const why = err instanceof Error ? err.message : String(err);
    keeping.log(`sandforge mcp: the whole answer of ${tool} (${handle}) could not be kept: ${why}`);
    kept = { unkept: why };
  }
  const digest = digestAnswer(answer, kept);
  if (!fitsWhole(digest)) {
    keeping.log(
      `sandforge mcp: the answer of ${tool} (${handle}), cut, still passes ${BUDGET_WORDS}: ` +
        `${bytesOf(digest.content[0]?.text ?? '')} bytes of text and ` +
        `${bytesOf(JSON.stringify(digest.structuredContent))} of JSON`,
    );
  }
  return digest;
}

// ─── answer_read ─────────────────────────────────────────────────────────────

/** What `answer_read` reads: a slice of a whole answer kept. */
export interface AnswerReadArgs {
  answer: string;
  path: string;
  offset?: number | undefined;
  limit?: number | undefined;
}

/** The most `limit` may ask for. */
const LIMIT_MOST = 100_000;

/** The tool that reads the rest of an answer cut, as the server declares it, but its run. */
export const ANSWER_READ = {
  title: 'Read the rest of an answer',
  description:
    'Reads the rest of an answer cut to fit your context. A call whose answer passes ' +
    `${BUDGET_WORDS} keeps it whole on this machine, a day at least, and answers it cut: each ` +
    'part cut reads {count, first, ' +
    'truncated: true}, and structuredContent.cut names the answer (cut.answer) and the paths ' +
    'cut (cut.at). The refusals and their codes, the question of a plan, the totals, the ' +
    'costs, the journal and orgReaction are never cut. path "lines" reads the lines of its ' +
    'text, and "lines/N" the characters of its line N, one too long for a slice; a JSON ' +
    'Pointer as cut.at names one reads that part of its structured content ' +
    '("/answer/wholeOrg/leftOut/objects"; "" is the whole of it). offset is the first item, ' +
    'entry, line or character, limit the most of them; as many as fit by default, and the ' +
    'answer names the offset of the next. Reads this machine alone.',
  args: z.strictObject({
    answer: z
      .string()
      .regex(RUN_HANDLE, 'the id of an answer, mr-...')
      .describe('The answer, by the id its cut names (cut.answer).'),
    path: z
      .string()
      .max(2_000)
      .regex(
        /^(?:lines(?:\/(?:0|[1-9]\d*))?|\/[^\r\n]*|)$/,
        '"lines", "lines/N", or a JSON Pointer: "" or starting with "/"',
      )
      .describe(
        '"lines" for the lines of its text, "lines/12" for the characters of its line 12, ' +
          'or a JSON Pointer into its structured content, as cut.at names one: ' +
          '"/answer/wholeOrg/leftOut/objects"; "" for the whole of it.',
      ),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('The first item, entry, line or character to give (default 0).'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(LIMIT_MOST)
      .optional()
      .describe('The most items, entries, lines or characters to give (default: as many as fit).'),
  }),
};

/** A refusal of `answer_read`, its code and its words. */
interface ReadRefusal {
  code: 'ANSWER_UNKNOWN' | 'PATH_UNKNOWN';
  message: string;
}

/** The value at a JSON Pointer in `root`, or nothing when it names nothing. */
function valueAt(root: unknown, path: string): { value: unknown } | undefined {
  if (path === '') return { value: root };
  let value = root;
  for (const raw of path.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(value)) {
      if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) return undefined;
      value = value[Number(key)];
    } else if (isObject(value) && Object.hasOwn(value, key)) {
      value = value[key];
    } else {
      return undefined;
    }
  }
  return { value };
}

/** As many of `parts` from the first as fit `room` bytes, `limit` at most, one at least. */
function asFit<T>(
  parts: readonly T[],
  room: number,
  limit: number | undefined,
  size: (part: T) => number,
): T[] {
  const taken: T[] = [];
  let used = 0;
  for (const part of parts) {
    if (limit !== undefined && taken.length >= limit) break;
    const more = size(part) + 1;
    if (taken.length > 0 && used + more > room) break;
    taken.push(part);
    used += more;
  }
  return taken;
}

/** A value cut to fit `room` bytes, each list keeping the most first items that fit. */
function cutToFit(value: unknown, path: string, room: number): unknown {
  const made = (most: number) => cutValue(value, path, { most, cuts: [] });
  return made(mostThatFits(widest(value), (most) => bytesOf(JSON.stringify(made(most))) <= room));
}

/**
 * A slice of a whole answer kept, as `answer_read` gives it, or its refusal:
 * a path that names nothing in it. Pure.
 */
export function answerSlice(kept: AnswerKept, ask: AnswerReadArgs): ToolResult | ReadRefusal {
  const offset = ask.offset ?? 0;
  const of = `answer "${kept.answer}" of ${kept.tool}`;
  if (ask.path === 'lines') {
    const all = kept.text.split('\n');
    const room = TEXT_BUDGET - NOTE_ROOM;
    const shownOfLong = room / 4;
    // A line too long for a slice is read by its characters, from where this one stops.
    const lines = asFit(all.slice(offset), room, ask.limit, bytesOf).map((line, at) =>
      bytesOf(line) <= room
        ? line
        : `${line.slice(0, shownOfLong)} […${line.length - shownOfLong} characters left out: ` +
          `answer_read with path "lines/${offset + at}" and offset ${shownOfLong} gives them]`,
    );
    return slice(kept, ask.path, 'lines', all.length, offset, lines, [
      `answer_read: ${of}, its lines ${rangeWords(offset, lines.length, all.length)}`,
      ...lines,
    ]);
  }
  const line = /^lines\/(\d+)$/.exec(ask.path);
  if (line) {
    const all = kept.text.split('\n');
    const at = Number(line[1]);
    const text = all[at];
    if (text === undefined) {
      return {
        code: 'PATH_UNKNOWN',
        message:
          `answer_read: "${ask.path}" names nothing in ${of}: its text has ${all.length} ` +
          'lines, the first "lines/0". Nothing was read but this machine.',
      };
    }
    return charactersOf(kept, ask, text, `"${ask.path}", its line ${at}`);
  }
  const found = valueAt(kept.structuredContent, ask.path);
  if (!found) {
    return {
      code: 'PATH_UNKNOWN',
      message:
        `answer_read: "${ask.path}" names nothing in ${of}. Its structured content holds ` +
        `${Object.keys(kept.structuredContent).join(', ')}; cut.at in the answer cut names ` +
        'the parts cut, and an item of a list is named by where it is in the whole list, as ' +
        'the first ones are. Nothing was read but this machine.',
    };
  }
  const { value } = found;
  const room = STRUCTURED_BUDGET - 600 - bytesOf(ask.path) * 2;
  const words = (what: string, shown: number, count: number) =>
    `answer_read: ${of}, "${ask.path}": its ${what} ${rangeWords(offset, shown, count)}; they ` +
    'follow as JSON.';
  if (Array.isArray(value)) {
    const items = asFit(value.slice(offset), room, ask.limit, (item) =>
      bytesOf(JSON.stringify(item)),
    ).map((item, at) =>
      bytesOf(JSON.stringify(item)) <= room
        ? item
        : cutToFit(item, `${ask.path}/${offset + at}`, room),
    );
    return slice(kept, ask.path, 'items', value.length, offset, items, [
      words('items', items.length, value.length),
    ]);
  }
  if (isObject(value)) {
    const all = Object.entries(value);
    const entries = asFit(all.slice(offset), room, ask.limit, (entry) =>
      bytesOf(JSON.stringify(entry)),
    ).map(([key, each]): [string, unknown] => [
      key,
      bytesOf(JSON.stringify(each)) <= room
        ? each
        : cutToFit(each, `${ask.path}/${token(key)}`, room),
    ]);
    return slice(kept, ask.path, 'entries', all.length, offset, Object.fromEntries(entries), [
      words('entries', entries.length, all.length),
    ]);
  }
  if (typeof value === 'string') return charactersOf(kept, ask, value, `"${ask.path}"`);
  return answered(
    [`answer_read: ${of}, "${ask.path}": a value, whole; it follows as JSON.`],
    { answer: kept.answer, tool: kept.tool, path: ask.path, of: 'value', slice: value },
    false,
  );
}

/** A slice of the characters of a string, or of a line, as `answer_read` gives it. */
function charactersOf(
  kept: AnswerKept,
  ask: AnswerReadArgs,
  value: string,
  where: string,
): ToolResult {
  const offset = ask.offset ?? 0;
  const room = STRUCTURED_BUDGET - 600 - bytesOf(ask.path) * 2;
  let text = value.slice(offset, offset + (ask.limit ?? room));
  while (bytesOf(JSON.stringify(text)) > room) text = text.slice(0, Math.floor(text.length * 0.9));
  return slice(kept, ask.path, 'characters', value.length, offset, text, [
    `answer_read: answer "${kept.answer}" of ${kept.tool}, ${where}: its characters ` +
      `${rangeWords(offset, text.length, value.length)}; they follow as JSON.`,
  ]);
}

/** Which of `count` a slice gives, from `offset`. */
function rangeWords(offset: number, shown: number, count: number): string {
  if (shown === 0) return `from ${offset}: none, of ${count}`;
  return `${offset} to ${offset + shown - 1}, of ${count}`;
}

/** A slice as `answer_read` answers it: what it is, where the next one starts, then itself. */
function slice(
  kept: AnswerKept,
  path: string,
  of: 'lines' | 'items' | 'entries' | 'characters',
  count: number,
  offset: number,
  part: unknown,
  lines: readonly string[],
): ToolResult {
  const shown =
    typeof part === 'string'
      ? part.length
      : Array.isArray(part)
        ? part.length
        : Object.keys(part as object).length;
  const next = offset + shown < count && shown > 0 ? offset + shown : undefined;
  const [head = '', ...rest] = lines;
  return answered(
    [
      head,
      next !== undefined
        ? `answer_read with offset ${next} gives the next.`
        : 'Nothing of it follows these.',
      ...rest,
    ],
    {
      answer: kept.answer,
      tool: kept.tool,
      path,
      of,
      count,
      offset,
      shown,
      ...(next !== undefined ? { next } : {}),
      slice: part,
    },
    false,
  );
}

/** `answer_read`: a slice of the whole answer kept in `dir` by its id, or the refusal of it. */
export async function answerRead(dir: string, ask: AnswerReadArgs): Promise<ToolResult> {
  const kept = await readAnswer(dir, ask.answer);
  const read: ToolResult | ReadRefusal = kept
    ? answerSlice(keptWithoutValues(kept), ask)
    : {
        code: 'ANSWER_UNKNOWN',
        message:
          'answer_read: ' +
          (answerIsKept(dir, ask.answer)
            ? `the answer "${ask.answer}" is kept on this machine and does not read. `
            : `no answer "${ask.answer}" is kept on this machine. `) +
          'A call keeps its whole answer only when it answered it cut, until a server started a ' +
          'day or more later deletes it: the id is cut.answer in that answer. Once it is gone, a ' +
          'dry run or a preview called again answers again, and what a run wrote is in its ' +
          'journal, which its answer named. Nothing was read but this machine.',
      };
  return 'code' in read
    ? answered([read.message], { refusal: { code: read.code, message: read.message } }, true)
    : read;
}
