/**
 * The texts of one line a run in the mode `everything` leaves as read since a
 * write finds records by them, an External ID or a field an org holds unique
 * (`shortTextsOf`), and what of them holds personal data: a customer reference
 * made of someone's name went to the target as read, and nothing said so.
 *
 * Changed, the key would match nothing the next write brings, and two people
 * redacted alike would meet in a field that takes no value twice: it is read
 * as every other text is (`redactShortTexts`), written as the source holds it,
 * and named with the records whose value the run would have replaced something
 * in. One reading for a Forge clone and an Autopilot run. Counts and names of
 * fields: no value.
 */

import type { ForgeFieldsAnonymized, HeldInKeys } from '@sandforge/shared';

import { redactShortTexts, type ShortText } from './valuesOfTheRow.js';

/** The keys of an object's rows, and what notes one that holds personal data. */
export interface KeysToRead {
  /** Under the names the rows hold them by. */
  texts: readonly ShortText[];
  /** Called once per record and field. */
  holds: (field: string) => void;
}

/**
 * Read the keys a record holds for personal data, and note each that holds
 * some. Nothing of the record is changed.
 *
 * @param record - The record, its keys as read.
 * @param known - What its other texts are read for.
 */
export function readKeys(
  { texts, holds }: KeysToRead,
  record: Readonly<Record<string, unknown>>,
  known: Omit<Parameters<typeof redactShortTexts>[3], 'lostItsEnd'>,
): void {
  const redacted: Record<string, unknown> = {};
  redactShortTexts(texts, record, redacted, known);
  for (const [name, value] of Object.entries(redacted)) if (value !== record[name]) holds(name);
}

/** The keys of a run that hold personal data, counted as its rows are written. */
export class KeysHolding {
  private readonly held = new Map<string, Map<string, number>>();

  /**
   * The keys of an object, to read in its rows.
   *
   * @param texts - The keys, by the names the rows hold them under.
   * @param rename - Source to target field names: a key is counted under its source name.
   */
  of(
    objectApiName: string,
    texts: readonly ShortText[],
    rename: Readonly<Record<string, string>> = {},
  ): KeysToRead {
    const sourceOf = new Map(Object.entries(rename).map(([source, target]) => [target, source]));
    return {
      texts,
      holds: (field) => {
        const held = this.held.get(objectApiName) ?? new Map<string, number>();
        this.held.set(objectApiName, held);
        const name = sourceOf.get(field) ?? field;
        held.set(name, (held.get(name) ?? 0) + 1);
      },
    };
  }

  /** What the run's result says of them: nothing when none held any. */
  report(): { heldInKeys?: HeldInKeys } {
    if (this.held.size === 0) return {};
    return {
      heldInKeys: Object.fromEntries(
        [...this.held].map(([objectApiName, fields]) => [
          objectApiName,
          Object.fromEntries([...fields].sort(([a], [b]) => a.localeCompare(b))),
        ]),
      ),
    };
  }
}

/** Each key as a line names it: `Object.Field (n record(s))`. */
export function heldKeysNamed(heldInKeys: HeldInKeys | undefined): string[] {
  return Object.entries(heldInKeys ?? {}).flatMap(([object, fields]) =>
    Object.entries(fields).map(([field, records]) => `${object}.${field} (${records} record(s))`),
  );
}

/**
 * The line of a run's results that names the keys it wrote as read that hold
 * personal data, with the records of each, and what has them replaced.
 *
 * @param dryRun - A dry run says what it would write.
 * @param leaveOut - What leaves such a field out of the copy, for a command that can.
 */
export function heldInKeysLines(
  heldInKeys: HeldInKeys | undefined,
  dryRun: boolean,
  leaveOut?: string,
): string[] {
  const named = heldKeysNamed(heldInKeys);
  if (named.length === 0) return [];
  return [
    `${dryRun ? 'would be written as read' : 'written as read'} though personal data was found in ` +
      `${named.length === 1 ? 'it' : 'them'}: ${named.join(', ')}: an External ID, or a field an ` +
      'org holds unique, is a key a write finds records by; one the source org classifies as ' +
      'personal (Setup, Compliance Categorization) is anonymized' +
      `${leaveOut === undefined ? '' : `, and ${leaveOut} leaves one out of the copy`}` +
      '; --json counts them under heldInKeys',
  ];
}

/**
 * The same of a replay, whose fields are masked as the take read the org's
 * classification, or as the other org holds it for what the take kept none of.
 *
 * @param target - What the other org is named by.
 */
export function heldInReplayKeysLines(
  heldInKeys: HeldInKeys | undefined,
  target: string,
): string[] {
  const named = heldKeysNamed(heldInKeys);
  if (named.length === 0) return [];
  return [
    `written as read though personal data was found in ${named.length === 1 ? 'it' : 'them'}: ` +
      `${named.join(', ')}: an External ID, or a field ${target} holds unique, is a key a write ` +
      'finds records by; one classified as personal (Setup, Compliance Categorization) is masked: ' +
      `classify it in the checkpoint's org before its take, or in ${target} when the checkpoint ` +
      'keeps no classification',
  ];
}

/**
 * The keys a run wrote as read, the personal ones its upsert went by and those
 * that hold personal data together, each once.
 */
export function withHeldInKeys(
  keysAsRead: readonly ForgeFieldsAnonymized[] | undefined,
  heldInKeys: HeldInKeys | undefined,
): ForgeFieldsAnonymized[] {
  const kept = new Map((keysAsRead ?? []).map((key) => [key.objectApiName, [...key.fields]]));
  for (const [object, fields] of Object.entries(heldInKeys ?? {})) {
    kept.set(object, [...new Set([...(kept.get(object) ?? []), ...Object.keys(fields)])].sort());
  }
  return [...kept].map(([objectApiName, fields]) => ({ objectApiName, fields }));
}
