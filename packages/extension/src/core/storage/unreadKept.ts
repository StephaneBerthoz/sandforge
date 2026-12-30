import { rename } from 'node:fs/promises';
import type * as z from 'zod';
import type { ConfigStore } from './ConfigStore.js';

/** Where a line about a kept file goes: the log of the extension, the errors of a command. */
type SayLine = (line: string) => void;

const onStderr: SayLine = (line) => void process.stderr.write(`${line}\n`);

let say: SayLine = onStderr;

/** What was said already: a store read at every click says it once. */
const said = new Set<string>();

/** Say through `line` what does not read from now on; on standard error unless told. */
export function sayUnreadThrough(line: SayLine = onStderr): void {
  say = line;
  said.clear();
}

/**
 * What of a kept file its schema refused, by where it is and why:
 * `run.startedAt: Invalid input: expected string, received undefined`.
 *
 * @param under - Where in the file the value read stands, when it is a part of it.
 */
export function unreadWords(error: z.ZodError, under?: string): string {
  return error.issues
    .slice(0, 3)
    .map(({ path, message }) => {
      const at = [...(under === undefined ? [] : [under]), ...path.map(String)].join('.');
      return at === '' ? message : `${at}: ${message}`;
    })
    .join('; ');
}

/**
 * Say, once, that `name` is kept and does not read, and why. A reader that
 * goes on without what it cannot read answers as though nothing were kept:
 * whoever kept it is told, by its name.
 */
export function sayUnread(name: string, why: string): void {
  sayKept(`${name} is kept, and does not read: ${why}. It is left out.`);
}

/** Say, once, a line of the caller's own on what it keeps: where a file was put, what may be missed. */
export function sayKept(line: string): void {
  if (said.has(line)) return;
  said.add(line);
  say(line);
}

/** What the name of a file set aside adds to its own, before a number. */
export const ASIDE = '.unread-';

/** What the key of an entry of the store set aside opens on, before its own and a number. */
const KEY_ASIDE = 'unread:';

/** The name `file`, which does not read, is kept under once another is written in its place. */
export function asideOf(file: string): string {
  return `${file}${ASIDE}${Date.now()}`;
}

/** Say, once, that `name` did not read, and where it is kept now that a new one takes its place. */
export function sayAside(name: string, aside: string, more = ''): void {
  sayKept(`${name} did not read: it is kept as ${aside}, and a new one takes its place.${more}`);
}

/** Put a file that does not read out of the way of the one about to be written, and say where. */
export async function setFileAside(file: string): Promise<void> {
  const aside = asideOf(file);
  await rename(file, aside);
  sayAside(file, aside);
}

/**
 * Before another value is written under `key`: keep the one there under a key
 * of its own when `reads` says it does not read, and say so. That key opens
 * on none a store lists its own by.
 *
 * @param name - What it is, as the line names it.
 */
export function setKeyAside(
  store: Pick<ConfigStore, 'get' | 'set'>,
  key: string,
  reads: (value: unknown) => boolean,
  name: string,
): void {
  const value = store.get<unknown>(key);
  if (value === undefined || reads(value)) return;
  const aside = `${KEY_ASIDE}${key}:${Date.now()}`;
  store.set(aside, value, 'unread');
  sayAside(name, aside);
}

/** Delete what was set aside of `key`: what it was kept for is deleted. */
export function deleteKeysAside(
  store: Pick<ConfigStore, 'getKeysByPrefix' | 'delete'>,
  key: string,
): void {
  for (const aside of store.getKeysByPrefix(`${KEY_ASIDE}${key}:`)) store.delete(aside);
}

/**
 * `value` as `schema` reads it, or undefined: for nothing kept, and for what
 * does not read, which is said (`sayUnread`).
 *
 * @param name - What it is, as the line names it: `The saved masking template tpl-1`.
 */
export function readKept<T>(schema: z.ZodType<T>, value: unknown, name: string): T | undefined {
  if (value === undefined) return undefined;
  const read = schema.safeParse(value);
  if (read.success) return read.data;
  sayUnread(name, unreadWords(read.error));
  return undefined;
}

/** The JSON of a kept file as {@link readKept} reads a value; `text` undefined, nothing is kept. */
export function readKeptText<T>(
  schema: z.ZodType<T>,
  text: string | undefined,
  name: string,
): T | undefined {
  if (text === undefined) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    sayUnread(name, 'it is not JSON');
    return undefined;
  }
  return readKept(schema, raw, name);
}

/**
 * Say a whole line of a file that is none its reader knows, by the first thing
 * it names. One cut short as it was written is no line, and is not said.
 *
 * @param file - What the line is of: `the file of the run sync-1`.
 */
export function sayUnknownLine(file: string, line: unknown): void {
  if (line === undefined) return;
  const [key] = typeof line === 'object' && line !== null ? Object.keys(line) : [];
  sayUnread(`A line of ${file}`, `this version reads no line of ${key ?? 'that kind'} so written`);
}

/** A list of a store, told apart: what reads, and what does not, as it is kept. */
export interface EachKept<T> {
  read: T[];
  /**
   * What does not read, untouched: a store that writes its list whole writes
   * these back, or what one version cannot read is lost for the one that can.
   */
  unread: unknown[];
}

/**
 * Each entry of a kept list as `schema` reads it; one that does not is said,
 * and handed back. So is a value that is no list, as the one entry it holds.
 */
export function readEachKept<T>(schema: z.ZodType<T>, value: unknown, name: string): EachKept<T> {
  const each: EachKept<T> = { read: [], unread: [] };
  if (value === undefined) return each;
  if (!Array.isArray(value)) {
    each.unread.push(value);
    sayUnread(name, 'it is not a list');
    return each;
  }
  for (const entry of value as unknown[]) {
    const read = schema.safeParse(entry);
    if (read.success) each.read.push(read.data);
    else {
      each.unread.push(entry);
      sayUnread(
        `An entry of ${name.charAt(0).toLowerCase()}${name.slice(1)}`,
        unreadWords(read.error),
      );
    }
  }
  return each;
}
