/**
 * The block a dry run ends on: that nothing was written, what a real run
 * would write, and whether it would go — with the line that runs it — or be
 * refused, each reason under its code.
 *
 * A seed's dry run ended on `created: 30`, and a clone's on its counts of
 * calls and remaps: whoever read the end of the output, as a terminal shows
 * it, could not tell whether the org was filled, whether a real run would go,
 * nor what to type next.
 */

import { commandOf, typedWord } from './invocation.js';
import { relayedBy } from './relayWords.js';
import type { RunRefusal } from './runRefused.js';
import type { Tool } from './sandforge.js';

/** What a real run would write of one object. */
export interface DryRunObjectCount {
  objectApiName: string;
  count: number;
}

/** What a dry run says last. */
export interface DryRunVerdict {
  /** What the command calls its dry run: `Dry run`, unless it is a plan. */
  label?: string;
  /** The org the real run writes to, as its line names it. */
  target: string;
  /**
   * What a real run would write, per object, in the order the dry run said
   * them, the verb it writes them by — `create`, `copy`, `mask` —, and how
   * many records it would fail on, as the lines above it say why.
   */
  writes?: {
    verb: string;
    objects: readonly DryRunObjectCount[];
    /** What it would delete, per object, said apart from what it writes: a Sync's. */
    deletes?: readonly DryRunObjectCount[];
    failed?: number;
    /** The objects it would leave out whole, each with none written and none failed. */
    leftOut?: readonly string[];
    /**
     * Where the dry run read too little to tell how many: the most it would
     * write of each of `objects` and the least it would fail on, those above
     * being then the least and the most, and what was not read.
     */
    atBest?: { objects: readonly DryRunObjectCount[]; failed: number; why: string };
  };
  /** What a real run would do, in the command's own words, where it is no count per object. */
  wouldDo?: string;
  /**
   * Whether a real run would fail as the dry run did, writing nothing, as
   * the lines above say why: a seed whose template does not hold. So would
   * one that would write no record and fail on some.
   */
  fails?: boolean;
  /** What a real run would be refused for: none, and it would go. */
  refusals: readonly RunRefusal[];
  /** What else would refuse it, which the command says without a code. */
  alsoRefused?: readonly string[];
  /**
   * The error the dry run stopped on before its end, which a real run would
   * meet too, when it has no code to be refused under: what a real run would
   * do past it is not known, and no line is given to run it.
   */
  unfinished?: string;
  /** The words of the real run's line after the command: {@link realRunWords}. */
  realRun: { tool: Tool; words: readonly string[] };
  /** What the real run asks before it writes, said above its line in place of `A real run would go`. */
  asksFirst?: string;
  /** What the line leaves out of the dry run's, and why, said under it. */
  notes?: readonly string[];
  /** Said in place of the line when a real run would change nothing, and what it would leave as it is. */
  nothingToDo?: readonly string[];
  /**
   * Said in place of the line, and of `nothingToDo`, when the dry run read
   * too little to know whether a real run would go: a quick plan's.
   */
  notKnown?: string;
  /** Whether the lines just above end on the refusals, whose codes alone are said again. */
  refusalsSaidAbove?: boolean;
  /**
   * How a real run that nothing refuses would end when it would leave some of
   * what it is asked to take, how much and why: said last, as the dry run
   * ends on the code that run would.
   */
  leaves?: string;
}

/** The objects a count names one by one; the rest are counted. */
const NAMED_OBJECTS = 5;

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * Records counted per object, `30 records in 1 object (Contact 30)`, or
 * nothing when every object is at 0, whose objects are not named.
 */
export function countsOf(objects: readonly DryRunObjectCount[]): string | undefined {
  const written = objects.filter(({ count }) => count > 0);
  const total = written.reduce((sum, { count }) => sum + count, 0);
  if (total === 0) return undefined;
  const named = written
    .slice(0, NAMED_OBJECTS)
    .map(({ objectApiName, count }) => `${objectApiName} ${count}`);
  const more = written.length - NAMED_OBJECTS;
  return (
    `${plural(total, 'record')} in ${plural(written.length, 'object')} ` +
    `(${named.join(', ')}${more > 0 ? `, and ${more} more` : ''})`
  );
}

/**
 * Records counted per object where only the least and the most are known, `at
 * least 1 record, and at most 8 in 2 objects (Contact 0 to 5, Case 1 to 3)`.
 */
function countsBetween(
  least: readonly DryRunObjectCount[],
  most: readonly DryRunObjectCount[],
): string | undefined {
  const total = (objects: readonly DryRunObjectCount[]): number =>
    objects.reduce((sum, { count }) => sum + count, 0);
  const atLeast = new Map(least.map(({ objectApiName, count }) => [objectApiName, count]));
  const written = most.filter(({ count }) => count > 0);
  if (written.length === 0) return undefined;
  const named = written.slice(0, NAMED_OBJECTS).map(({ objectApiName, count }) => {
    const from = atLeast.get(objectApiName) ?? 0;
    return `${objectApiName} ${from === count ? count : `${from} to ${count}`}`;
  });
  const more = written.length - NAMED_OBJECTS;
  const where =
    `in ${plural(written.length, 'object')} ` +
    `(${named.join(', ')}${more > 0 ? `, and ${more} more` : ''})`;
  return total(least) === 0
    ? `at most ${plural(total(most), 'record')} ${where}, and maybe none`
    : `at least ${plural(total(least), 'record')}, and at most ${total(most)} ${where}`;
}

/** How many records a real run would fail on, in one sentence after what it would write; none for zero. */
function failedWords(
  { failed = 0, atBest }: NonNullable<DryRunVerdict['writes']>,
  saidWhere: string,
): string {
  if (failed === 0) return '';
  if (atBest?.failed === 0) {
    return ` At most ${plural(failed, 'record')} would fail, ${saidWhere}: ${atBest.why}.`;
  }
  return atBest
    ? ` At least ${plural(atBest.failed, 'record')} would fail, and at most ${failed}, ` +
        `${saidWhere}: ${atBest.why}.`
    : ` ${plural(failed, 'record')} would fail, ${saidWhere}.`;
}

/**
 * What a real run would write, in one sentence: `Would create 30 records in
 * 1 object (Contact 30).` What it would delete is said apart: a deletion
 * counted among the writes went unread on the line read last. Exported so it
 * can be tested.
 *
 * @param inJson - Whether the dry run said why in the JSON it printed alone.
 */
export function wouldWriteLine(
  writes: NonNullable<DryRunVerdict['writes']>,
  inJson = false,
): string {
  const { verb, objects, deletes = [], leftOut = [], atBest } = writes;
  const saidWhere = inJson ? 'as the JSON says' : 'as said above';
  const more = leftOut.length - NAMED_OBJECTS;
  const failing =
    failedWords(writes, saidWhere) +
    (leftOut.length > 0
      ? ` Left out whole, ${saidWhere}: ${leftOut.slice(0, NAMED_OBJECTS).join(', ')}` +
        `${more > 0 ? `, and ${more} more` : ''}.`
      : '');
  const written = atBest ? countsBetween(objects, atBest.objects) : countsOf(objects);
  const deleted = countsOf(deletes);
  if (written === undefined && deleted === undefined) return `Would ${verb} no record.${failing}`;
  if (written === undefined) return `Would delete ${deleted}.${failing}`;
  return `Would ${verb} ${written}${deleted !== undefined ? `, and delete ${deleted}` : ''}.${failing}`;
}

/** Whether a real run would write no record for sure and fail on some: it would go, to fail. */
function failsWhole(writes: DryRunVerdict['writes']): boolean {
  if (writes === undefined || (writes.failed ?? 0) === 0) return false;
  const most = writes.atBest?.objects ?? writes.objects;
  return countsOf(most) === undefined && countsOf(writes.deletes ?? []) === undefined;
}

/** How a dry run's words become the real run's. */
export interface RealRunChange {
  /** The switches the real run leaves out: `--dry-run` when none is named. */
  drop?: readonly string[];
  /** The flags the real run leaves out, each with the value after it. */
  dropValues?: readonly string[];
  /** Words the real run adds, last: `--seed 7` for the seed a dry run drew. */
  add?: readonly string[];
  /** The command word the real run takes in place of the dry run's first one: `apply` for `plan`. */
  firstWord?: string;
}

/**
 * The words a real run is typed with after its command: the dry run's, its
 * `--dry-run` left out, with what else `change` says. Exported so it can be
 * tested against the command's own reading of its line.
 *
 * @param words - The dry run's line after the program and the script.
 */
export function realRunWords(words: readonly string[], change: RealRunChange = {}): string[] {
  const drop = new Set(change.drop ?? ['--dry-run']);
  const dropValues = new Set(change.dropValues ?? []);
  const kept: string[] = [];
  for (let i = 0; i < words.length; i++) {
    if (drop.has(words[i])) continue;
    if (dropValues.has(words[i])) {
      i++;
      continue;
    }
    kept.push(words[i]);
  }
  if (change.firstWord !== undefined && kept.length > 0) kept[0] = change.firstWord;
  return [...kept, ...(change.add ?? [])];
}

/**
 * The line a real run is typed with, each word as the shell it is typed in
 * reads it back whole. Exported so it can be tested.
 */
export function realRunLine({ tool, words }: DryRunVerdict['realRun']): string {
  return [commandOf(tool), ...words.map((word) => typedWord(word))].join(' ');
}

/**
 * The lines a dry run ends on. Its reader is told the line to run only when
 * nothing would refuse it, and the line copies what was typed: a flag that
 * lifts a refusal is named by the refusal's own words, for a person to decide.
 */
export function dryRunVerdictLines(verdict: DryRunVerdict): string[] {
  const refused = verdict.refusals.length + (verdict.alsoRefused ?? []).length > 0;
  return [
    ...verdictLines(verdict),
    // Refused, or stopped short, the run it is of would not get to what it leaves.
    ...(verdict.leaves !== undefined && !refused && verdict.unfinished === undefined
      ? [verdict.leaves]
      : []),
  ];
}

/** {@link dryRunVerdictLines}, but for what the real run would leave. */
function verdictLines(verdict: DryRunVerdict): string[] {
  const lines = ['', `${verdict.label ?? 'Dry run'}: nothing was written to ${verdict.target}.`];
  // Under --json what fails is in the document on stdout, and no line above
  // these, on stderr, says it.
  const inJson = verdict.realRun.words.includes('--json');
  if (verdict.writes) lines.push(wouldWriteLine(verdict.writes, inJson));
  if (verdict.wouldDo !== undefined) lines.push(verdict.wouldDo);
  const { refusals } = verdict;
  const also = verdict.alsoRefused ?? [];
  if (verdict.unfinished !== undefined) {
    lines.push(
      `The dry run stopped before its end (${verdict.unfinished}): a real run would stop there ` +
        'too. Run the dry run again once that is fixed.',
    );
  }
  if (refusals.length + also.length === 0) {
    if (verdict.unfinished !== undefined) return lines;
    if (verdict.fails === true || failsWhole(verdict.writes)) {
      lines.push(
        `A real run would fail too: fix what ${inJson ? 'the JSON names' : 'the lines above name'}, ` +
          'then run the dry run again.',
      );
      return lines;
    }
    if (verdict.asksFirst !== undefined) lines.push(verdict.asksFirst);
    if (verdict.notKnown !== undefined) return [...lines, verdict.notKnown];
    if (verdict.nothingToDo !== undefined) return [...lines, ...verdict.nothingToDo];
    lines.push(
      verdict.asksFirst !== undefined ? 'To run it:' : 'A real run would go. To run it:',
      `  ${realRunLine(verdict.realRun)}`,
      ...(verdict.notes ?? []),
    );
    return lines;
  }
  const reasons = plural(refusals.length + also.length, 'reason');
  if (verdict.refusalsSaidAbove === true) {
    const codes = refusals.map(({ code }) => code);
    lines.push(
      `A real run would be refused, ${reasons}, said above` +
        (codes.length > 0 ? `: ${codes.join(', ')}.` : '.'),
    );
    return lines;
  }
  lines.push(
    `A real run would be refused, ${reasons}:`,
    ...refusals.map(({ code, message }) => `  ${code}: ${message}`),
    ...also.map((message) => `  ${message}`),
  );
  return lines;
}

/**
 * Say the block a dry run ends on, with `say`: unless another command relays
 * this script's lines — an environment, the MCP server —, whose reader runs
 * that command, not this script's line, and is told its verdict by it.
 */
export function sayDryRunVerdict(verdict: DryRunVerdict, say: (line: string) => void): void {
  if (relayedBy() !== undefined) return;
  for (const line of dryRunVerdictLines(verdict)) say(line);
}
