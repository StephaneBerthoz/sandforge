/**
 * What the MCP server leaves out of an answer before it goes to the agent's
 * model: the values of records an org's words quote.
 *
 * A tool answers counts, codes, field names and Ids, and relays the org's
 * words in a refusal. Salesforce quotes the rejected value in some of them —
 * an invalid email address, a value too long, a bad picklist value, a value
 * of the wrong type, a malformed Id —, and a validation rule's message or an
 * Apex trigger's error is free text an org's admins wrote, which can name
 * anything. Those went to the model as they were.
 *
 * Here, every answer of `tools/call` is read once more: the value such a
 * message quotes becomes `<value>`, the text an org's admins or code wrote
 * `<message written in the org>`, and every email address and phone number
 * left anywhere `<email>` or `<phone>`, but one the call itself gave in its
 * arguments — an org named by its username, the number a query asks for — and
 * the users the sandforge.yaml of an environment tool's call names, the
 * sandbox's suffix after their username or not. When anything was left out,
 * the whole answer as the scripts gave it is kept on this machine, its
 * owner's alone, a day, and the answer names that file for the person. The
 * terminal's output does not change, and neither do the names of the people
 * who last changed records, which a rewind's preview shows on purpose.
 */

import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { parse } from 'yaml';

import { plainDigits, replaceInPlainDigits } from '@sandforge/shared';
import {
  EMAIL_ADDRESS,
  WRITTEN_PHONE,
  isWrittenPhone,
} from '../src/modules/seed/AIDataGenerator.js';
import { keepAnswer, readAnswer, type AnswerKept } from './mcpRuns.js';

/** What stands for a value the platform's own message quotes. */
export const VALUE_LEFT_OUT = '<value>';

/** What stands for the words an org's admins or its code wrote. */
export const MESSAGE_LEFT_OUT = '<message written in the org>';

/** What stands for an email address, and for a phone number. */
export const EMAIL_LEFT_OUT = '<email>';
export const PHONE_LEFT_OUT = '<phone>';

/** The end of a line, or of the text. */
const LINE_END = String.raw`(?:[\r\n]|$)`;

/** A status code as it opens a reason: two words of it at least, `FIELD_INTEGRITY_EXCEPTION`. */
const STATUS_CODE = String.raw`[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+`;

/**
 * The fields a reason names after its message: ` [Email]`, an Apex
 * DmlException's `: [Email]` (never a list of numbers, which JSON in a value
 * holds), a Bulk API job's `:Email --` or `:--`.
 */
const FIELDS = String.raw`(?::? \[[A-Za-z][\w ,.]*\]|:(?:\w+(?: \w+)*)? ?--)`;

/** The lines of code an Apex error went through: where it threw, and no value. */
const STACK = String.raw`(?:(?<!\s)\s+(?:(?:Trigger|Class|AnonymousBlock)[\w.]*: line \d+, column \d+\s*)+)`;

/** What follows a reason on its line: the next one, or how many more its record had. */
const NEXT_REASON = String.raw`(?:; ${STATUS_CODE}: | \(and \d+ more\))`;

/** How far the value or the message a reason quotes is read. */
interface Reach {
  /** What it holds: a quote in it ends nothing. */
  quoted: string;
  /**
   * What it ends before: the end of its text or the next reason, the fields
   * and the lines of code named just before either kept. A word in brackets
   * anywhere else is of the message: read as a field, it let out the rest of
   * "Client [Name] is blocked, call …".
   */
  end: string;
}

const reachTo = (quoted: string, textEnd: string): Reach => ({
  quoted,
  end: `(?=${FIELDS}?${STACK}?${FIELDS}?(?:${textEnd}|${NEXT_REASON}))`,
});

/** In the lines a script said, each reason on one of them (`onOneLine`): to its line's end. */
const ON_ITS_LINE = reachTo(String.raw`[^\n]*?`, LINE_END);

/**
 * In a string of a JSON answer, which holds the whole of a reason: over its
 * lines, to the string's end. An admin writes a message on several lines, and
 * those after the first name a customer as well as it does.
 */
const IN_ITS_STRING = reachTo('[^]*?', '$');

/** The words before a value too long. */
const TOO_LONG = 'data value too large: ';

/** The length a value may have, which the platform writes after one too long. */
const MAX_LENGTH = String.raw` \(max length=\d+\)`;

/** What an answer cut to fit an agent's context writes in place of the rest of a line, or of lines. */
const CUT_MARK = String.raw`[ \n]\[… ?\d+ (?:characters|lines) left out`;

/** The words before each value the platform quotes in a message of its own, but one too long. */
const VALUE_INTROS: readonly string[] = [
  'invalid email address: ',
  'bad value for restricted picklist field: ',
  'value not of required type: ',
  'id value of incorrect type: ',
  'malformed id:? ',
  'invalid (?:date|datetime|number|double|integer|currency|boolean|time)(?: format)?: ',
];

/**
 * The words before a value the platform quotes in its own messages: a value
 * too long (`STRING_TOO_LONG`, its value before the length it may have, a
 * text of several lines often: left out up to that length, or, where the
 * answer was cut before it, up to the cut), an invalid email address, a bad
 * value of a restricted picklist, a value not of the field's type (a number, a
 * date, a boolean), a malformed or mistyped Id.
 */
const quotedValues = ({ quoted, end }: Reach): readonly RegExp[] => [
  new RegExp(`(${TOO_LONG})(?:(?!${TOO_LONG})[^])*?(${MAX_LENGTH})`, 'gi'),
  new RegExp(
    `(${TOO_LONG})(?!${VALUE_LEFT_OUT}${MAX_LENGTH})[^]*?` +
      `(?=${FIELDS}?${NEXT_REASON}|${FIELDS}${LINE_END}|${CUT_MARK}|$)`,
    'gi',
  ),
  ...VALUE_INTROS.map((words) => new RegExp(`(${words})${quoted}${end}`, 'gi')),
];

/**
 * A code, then what it is followed by before its message: `: ` (a REST call),
 * `:` (a Bulk API job), `): ` (a script's `refused (CODE): `), a space (a
 * users run's refusal), or, after an Apex DmlException's `first error: `,
 * `, `; then `then`. Never the fields of a group's head line, `CODE (Name)`,
 * which holds no message.
 */
const messageOf = (code: string, then = '') =>
  String.raw`((?:[Ff]irst error: ${code}, |${code}\)?(?:: ?| ))${then}(?!\([\w ,.]+\)${LINE_END}))`;

/**
 * A trigger's name and event, up to what it was caused by: on the same line, or
 * two lines below, as the REST API gives it.
 */
const TRIGGER_EVENT = String.raw`(?:[\w.]+: execution of \w+(?: |\s+(?=caused by: |${MESSAGE_LEFT_OUT})))?`;

/**
 * The codes whose message an org's admins or its code wrote: a trigger that
 * threw, whose name and event stay (`AccountTrigger: execution of
 * BeforeInsert`), what it was caused by left out, an error it wrapped with
 * it; a validation rule and an Apex `addError` (both
 * `FIELD_CUSTOM_VALIDATION_EXCEPTION`).
 */
const writtenInTheOrg = ({ quoted, end }: Reach): readonly RegExp[] => [
  new RegExp(messageOf('CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY', TRIGGER_EVENT) + quoted + end, 'g'),
  new RegExp(messageOf('FIELD_CUSTOM_VALIDATION_EXCEPTION') + quoted + end, 'g'),
  // A trigger that threw as a record was deleted is said under the delete's own code.
  new RegExp(String.raw`([\w.]+: execution of \w+\s+)(?=caused by: )` + quoted + end, 'g'),
];

/** What each kind of text is read by. */
const patternsOf = (reach: Reach) => ({
  values: quotedValues(reach),
  written: writtenInTheOrg(reach),
});
const LINES_READ_BY = patternsOf(ON_ITS_LINE);
const STRINGS_READ_BY = patternsOf(IN_ITS_STRING);

/** The codes whose whole message an org's admins or its code wrote, as a JSON error names them. */
const WRITTEN_CODES: ReadonlySet<string> = new Set([
  'FIELD_CUSTOM_VALIDATION_EXCEPTION',
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
]);

/**
 * Whether an address is one the call itself gave, or a sandbox's username of
 * one: production's username, then the sandbox's suffix (`.uat`).
 */
function isKept(address: string, kept: ReadonlySet<string>): boolean {
  const key = address.toLowerCase();
  if (kept.has(key)) return true;
  for (const given of kept) if (key.startsWith(`${given}.`)) return true;
  return false;
}

/**
 * What an answer writes in digits as a phone number is written, and is none.
 * Taken for one, the number of the case an agent was asked to clone went out
 * of the very line that clones it.
 */
const NO_PHONE: readonly RegExp[] = [
  // A record Id made of digits alone.
  /^\d{15}(?:\d{3})?$/,
  // The number Salesforce gives a case, a contract or an order, eight digits
  // unless its admins chose more: no number is dialled with three zeros first.
  /^0\d{7}$/,
  /^000\d*$/,
  // A decimal, a count of a total.
  /^0[./]\d+$/,
  // A date and its hour.
  /^\d{1,2}([./-])\d{1,2}\1\d{4} \d{1,2}$/,
  // Counts in a row, two of them 0.
  /(?:^|[ ./-])0[ ./-](?:.*[ ./-])?0(?:[ ./-]|$)/,
];

/** What two writings of one phone number share: its digits. */
const digitsOf = (number: string): string => number.replace(/\D/g, '');

/** Whether a match of {@link WRITTEN_PHONE} is a phone number, not one of {@link NO_PHONE}. */
const isPhone = (number: string): boolean =>
  isWrittenPhone(number) && !NO_PHONE.some((other) => other.test(number));

/** A string as JSON writes it, its quotes with it. */
const JSON_STRING = /"[^"\\]*(?:\\.[^"\\]*)*"/g;

/** Whether a text is a JSON object or list. */
function isJson(text: string): boolean {
  if (!/^\s*[[{]/.test(text)) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Where a value or a message a reason quotes starts. */
const STARTS_A_REASON = new RegExp(
  [...VALUE_INTROS, ...WRITTEN_CODES, ': execution of '].join('|'),
  'i',
);

const STARTS_TOO_LONG = new RegExp(TOO_LONG, 'i');
const ENDS_TOO_LONG = new RegExp(MAX_LENGTH, 'i');

/** Whether a value too long that starts on a line, or did before it, goes on after it. */
function valueGoesOn(line: string, open: boolean): boolean {
  const parts = line.split(STARTS_TOO_LONG);
  return (open || parts.length > 1) && !ENDS_TOO_LONG.test(parts.at(-1) ?? '');
}

/**
 * A text in the parts it is read by: each line that is JSON, and the lines
 * between two of them. A line of JSON a value too long holds is the value's,
 * and so is one after the start of a reason, in a string that holds it whole.
 */
function partsOf(text: string, whole: boolean): Array<{ text: string; json: boolean }> {
  if (isJson(text)) return [{ text, json: true }];
  const parts: Array<{ text: string; json: boolean }> = [];
  let open = false;
  let reason = false;
  for (const line of text.split('\n')) {
    const json: boolean = !open && !reason && isJson(line);
    const last = parts.at(-1);
    if (json || last === undefined || last.json) parts.push({ text: line, json });
    else last.text += `\n${line}`;
    if (!json) open = valueGoesOn(line, open);
    reason ||= whole && !json && STARTS_A_REASON.test(line);
  }
  return parts;
}

/**
 * A text with the values of records it quotes left out, and how many were.
 * Where it is JSON, each of its strings is read as a text of its own, which
 * its JSON ends: a quote anywhere else is a character of the value it is in.
 *
 * @param kept - The addresses that stay, in small letters, and the phone
 *   numbers, by their digits: those the call gave.
 */
export function withoutRecordValues(
  text: string,
  kept: ReadonlySet<string>,
): { text: string; left: number } {
  return read(text, kept);
}

/** How a text is read. */
interface Reading {
  /** A string of JSON, which holds the whole of a reason, its lines with it. */
  whole?: boolean;
  /** Each line stays at its number: a value of three lines leaves two empty ones. */
  numbered?: boolean;
}

/** See {@link withoutRecordValues}. */
function read(
  text: string,
  kept: ReadonlySet<string>,
  how: Reading = {},
): { text: string; left: number } {
  let left = 0;
  const counted = (out: { text: string; left: number }): string => {
    left += out.left;
    return out.text;
  };
  const parts = partsOf(text, how.whole === true).map((part) =>
    part.json
      ? part.text.replace(JSON_STRING, (string) => {
          const value = JSON.parse(string) as string;
          const out = counted(read(value, kept, { whole: true }));
          return out === value ? string : JSON.stringify(out);
        })
      : counted(plainWithout(part.text, kept, how)),
  );
  return { text: parts.join('\n'), left };
}

/** How many line ends a text holds. */
const lineEndsOf = (text: string): number => text.split('\n').length - 1;

/** A text that is not JSON with the values of records it quotes left out, and how many were. */
function plainWithout(
  text: string,
  kept: ReadonlySet<string>,
  how: Reading,
): { text: string; left: number } {
  const readBy = how.whole === true ? STRINGS_READ_BY : LINES_READ_BY;
  let left = 0;
  const leaveOut =
    (by: string) =>
    (whole: string, before: string, after?: unknown): string => {
      const rest = typeof after === 'string' ? after : '';
      // Nothing between them, or left out already.
      if (whole === `${before}${rest}` || whole === `${before}${by}${rest}`) return whole;
      left += 1;
      const lines = how.numbered === true ? lineEndsOf(whole) - lineEndsOf(before + rest) : 0;
      return `${before}${by}${rest}${'\n'.repeat(lines)}`;
    };
  let out = text;
  for (const pattern of readBy.values) out = out.replace(pattern, leaveOut(VALUE_LEFT_OUT));
  for (const pattern of readBy.written) out = out.replace(pattern, leaveOut(MESSAGE_LEFT_OUT));
  out = out.replace(EMAIL_ADDRESS, (address: string) => {
    if (isKept(address, kept)) return address;
    left += 1;
    return EMAIL_LEFT_OUT;
  });
  out = replaceInPlainDigits(out, WRITTEN_PHONE, (number) => {
    if (!isPhone(number) || kept.has(digitsOf(number))) return undefined;
    left += 1;
    return PHONE_LEFT_OUT;
  });
  return { text: out, left };
}

/** Every string of a value with the values of records it quotes left out, keys as they are. */
function deepWithout(value: unknown, kept: ReadonlySet<string>, count: { left: number }): unknown {
  if (typeof value === 'string') {
    const out = read(value, kept, { whole: true });
    count.left += out.left;
    return out.text;
  }
  if (Array.isArray(value)) return value.map((item) => deepWithout(item, kept, count));
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    // An error as JSON gives its code beside its message: one an org wrote is left out whole.
    // One too long for the answer is an object by now, its first characters in it.
    const code = record.statusCode ?? record.errorCode ?? record.code;
    const written =
      typeof code === 'string' && WRITTEN_CODES.has(code) && (record.message ?? '') !== '';
    return Object.fromEntries(
      Object.entries(record).map(([key, item]) => {
        if (written && key === 'message' && item !== MESSAGE_LEFT_OUT) {
          count.left += 1;
          return [key, MESSAGE_LEFT_OUT];
        }
        return [key, deepWithout(item, kept, count)];
      }),
    );
  }
  return value;
}

/**
 * An answer kept whole on this machine as `answer_read` gives slices of it:
 * its values left out before it is cut in slices. Cut first, a slice that
 * starts past a message's code, the characters of a long line or the message
 * of an error named by its path, gave what the code would have left out.
 */
export function keptWithoutValues(answer: AnswerKept): AnswerKept {
  const given = new Set(answer.given);
  return {
    ...answer,
    text: read(answer.text, given, { numbered: true }).text,
    structuredContent: deepWithout(answer.structuredContent, given, { left: 0 }) as Record<
      string,
      unknown
    >,
  };
}

/** The email addresses and phone numbers a call's arguments give, any depth, as they are compared. */
function contactsGiven(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    for (const match of value.matchAll(EMAIL_ADDRESS)) into.add(match[0].toLowerCase());
    for (const match of plainDigits(value).matchAll(WRITTEN_PHONE)) {
      if (isPhone(match[0])) into.add(digitsOf(match[0]));
    }
  } else if (Array.isArray(value)) {
    for (const item of value) contactsGiven(item, into);
  } else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) contactsGiven(item, into);
  }
  return into;
}

/** What the server gives the reading: where whole answers are kept, its clock and its log. */
export interface ValuesKeeping {
  runs: { dir: string; newHandle: () => string };
  now: () => Date;
  log: (line: string) => void;
}

type CallResult = {
  content?: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
} & Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The most a sandforge.yaml is read to find its users: a file past it is no environment's. */
const ENV_FILE_MOST_BYTES = 1024 * 1024;

/** Every `username` a YAML value holds, any depth, as they are compared. */
function usernamesIn(value: unknown, into: Set<string>): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) usernamesIn(item, into);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'username' && typeof item === 'string') into.add(item.trim().toLowerCase());
      else usernamesIn(item, into);
    }
  }
  return into;
}

/**
 * The usernames the sandforge.yaml of an environment tool's call names, its
 * users resources' users: the person wrote them, the users lines name each
 * by them, and left out they no longer said which user a run refused. None
 * when the call is of another tool, or the file cannot be read as YAML.
 */
function usernamesOfTheFile(params: Record<string, unknown>): Set<string> {
  const args = isObject(params.arguments) ? params.arguments : {};
  if (typeof params.name !== 'string' || !params.name.startsWith('env_')) return new Set();
  if (typeof args.file !== 'string') return new Set();
  try {
    const path = resolve(args.file);
    const stat = statSync(path);
    // A device or a pipe is read for ever: a file of the disk, or nothing.
    if (!stat.isFile() || stat.size > ENV_FILE_MOST_BYTES) return new Set();
    return usernamesIn(parse(readFileSync(path, 'utf8')) as unknown, new Set());
  } catch {
    return new Set();
  }
}

/**
 * What the calls whose answer comes later gave, by the handle of each, for as
 * long as their server runs: a run handed back is answered by `run_status`,
 * whose own arguments name nothing but that handle.
 */
const GIVEN = new WeakMap<object, Map<string, ReadonlySet<string>>>();

/** The contacts the call `params` is of gave, and those of the call whose answer it reads. */
async function contactsKept(params: unknown, runs: ValuesKeeping['runs']): Promise<Set<string>> {
  if (!isObject(params)) return new Set();
  const kept = contactsGiven(params.arguments);
  for (const username of usernamesOfTheFile(params)) kept.add(username);
  const { answer, run } = isObject(params.arguments) ? params.arguments : {};
  if (typeof run === 'string') for (const each of GIVEN.get(runs)?.get(run) ?? []) kept.add(each);
  if (params.name === 'answer_read' && typeof answer === 'string') {
    for (const each of (await readAnswer(runs.dir, answer))?.given ?? []) kept.add(each);
  }
  return kept;
}

/**
 * Keep what a call gave for the calls that read the rest of its answer: with
 * the whole of one cut (`answer_read`), under the handle of a run still going
 * (`run_status`). Left out there, the users an environment's file names were
 * said in the first lines of an answer and `<email>` in the next.
 */
async function keepGiven(
  structured: Record<string, unknown> | undefined,
  kept: ReadonlySet<string>,
  runs: ValuesKeeping['runs'],
): Promise<void> {
  if (kept.size === 0 || structured === undefined) return;
  const { cut, running } = structured;
  if (isObject(running) && typeof running.run === 'string') {
    const given = GIVEN.get(runs) ?? new Map<string, ReadonlySet<string>>();
    GIVEN.set(runs, given.set(running.run, kept));
  }
  if (isObject(cut) && typeof cut.answer === 'string') {
    const whole = await readAnswer(runs.dir, cut.answer);
    if (whole) await keepAnswer(runs.dir, { ...whole, given: [...kept] });
  }
}

/**
 * The outcome of a `tools/call` with the values of records its answer quotes
 * left out; a refusal of the protocol, a call cancelled or an answer that
 * quotes none as it is. When it quotes some, the answer as the scripts gave
 * it is kept on this machine, and the answer says how many were left out and
 * where the person reads them (`valuesLeftOut`).
 *
 * @param params - The request's params: the addresses and phone numbers of its
 *   arguments stay, and the usernames of the sandforge.yaml an environment tool's names.
 */
export async function valuesLeftOut<O>(
  outcome: O,
  params: unknown,
  keeping: ValuesKeeping,
): Promise<O> {
  if (!isObject(outcome) || !isObject(outcome.result)) return outcome;
  const result = outcome.result as CallResult;
  const kept = await contactsKept(params, keeping.runs);
  // Unkept, the rest of the answer leaves more out: nothing is lost by it.
  await keepGiven(result.structuredContent, kept, keeping.runs).catch(() => undefined);
  const count = { left: 0 };
  const structured = isObject(result.structuredContent)
    ? (deepWithout(result.structuredContent, kept, count) as Record<string, unknown>)
    : undefined;
  const content = (result.content ?? []).map((part, i) => {
    // The JSON beside the lines is the structured content's own: written again from it.
    if (
      i > 0 &&
      structured !== undefined &&
      part.text === JSON.stringify(result.structuredContent)
    ) {
      return part;
    }
    const read = withoutRecordValues(part.text, kept);
    count.left += read.left;
    return { ...part, text: read.text };
  });
  if (count.left === 0) return outcome;
  const tool = isObject(params) && typeof params.name === 'string' ? params.name : 'tools/call';
  let file: string | undefined;
  try {
    file = await keepAnswer(keeping.runs.dir, {
      answer: keeping.runs.newHandle(),
      tool,
      keptAt: keeping.now().toISOString(),
      text: result.content?.[0]?.text ?? '',
      structuredContent: result.structuredContent ?? {},
      isError: result.isError === true,
    });
  } catch (err: unknown) {
    keeping.log(
      `sandforge mcp: the answer of ${tool} with its values could not be kept: ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
  }
  // A count and where the whole is, no more: a name, or an org's word no pattern here reads,
  // can still be in the answer, which a promise of none would deny.
  const said =
    `${count.left} value(s) left out of this answer; the answer as the scripts gave it ` +
    (file !== undefined
      ? `is kept on this machine for the person: ${file}.`
      : 'could not be kept on this machine.');
  const valuesLeft = { count: count.left, ...(file !== undefined ? { file } : {}) };
  const structuredOut =
    structured !== undefined ? { ...structured, valuesLeftOut: valuesLeft } : undefined;
  const parts = content.map((part, i) =>
    i === 0
      ? { ...part, text: part.text === '' ? said : `${part.text}\n${said}` }
      : structuredOut !== undefined && part.text === JSON.stringify(result.structuredContent)
        ? { ...part, text: JSON.stringify(structuredOut) }
        : part,
  );
  return {
    ...outcome,
    result: {
      ...result,
      content: parts,
      ...(structuredOut !== undefined ? { structuredContent: structuredOut } : {}),
    },
  };
}
