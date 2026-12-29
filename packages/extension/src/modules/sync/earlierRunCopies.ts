/**
 * What a run that anonymizes says of the records an earlier run of its saved
 * configuration copied: it reads past them, so it replaces nothing in them. A
 * pipeline run a second time, with everything asked, said "2 skipped" of two
 * people the first run had copied with their real names, and no more.
 *
 * No run keeps whether the one before it anonymized: the words say when the
 * records hold the source's data, never that they do. One of SandForge 1.95 or
 * earlier that did anonymize copied as read what the names an upsert may match
 * on held of a person: an opportunity's, an asset's.
 */

import type { RunAnonymizationMode, SyncConfig } from '@sandforge/shared';

import { syncAnonymizes } from './syncAnonymization.js';

/** What a run that anonymizes adds of them; undefined when nothing is to say. */
function notAnonymized(alreadyCopied: number, anonymizes: boolean): string | undefined {
  if (!anonymizes || alreadyCopied <= 0) return undefined;
  const one = alreadyCopied === 1;
  return (
    'not anonymized by this run: if that earlier run did not anonymize, ' +
    `${one ? 'it keeps' : 'they keep'} the source's personal data, and if it ran in SandForge 1.95 or ` +
    "earlier, what a name such as an opportunity's holds of it; delete what that run created and " +
    `run this again, or mask ${one ? 'it' : 'them'} in the target with Data operations`
  );
}

/**
 * The lines `sandforge sync` prints under an object, of a run and of a
 * simulation: how many an earlier run copied, and what a run that anonymizes
 * leaves in them.
 */
export function earlierCopiesLines(
  alreadyCopied: number | undefined,
  anonymizes: boolean,
): string[] {
  if (alreadyCopied === undefined) return [];
  const left = notAnonymized(alreadyCopied, anonymizes);
  return [
    `${alreadyCopied} already copied by an earlier run of this configuration, left as they are`,
    ...(left !== undefined ? [left] : []),
  ];
}

/**
 * In the line of a pipeline's Sync step, opening on the separator it follows:
 * the records of every object together. Empty when the run anonymizes nothing,
 * or read past none.
 *
 * @param mode - The mode the step's records go in.
 */
export function earlierCopiesWords(
  config: Pick<SyncConfig, 'anonymize'>,
  mode: RunAnonymizationMode,
  objects: readonly { alreadyCopied?: number }[],
): string {
  const copied = objects.reduce((total, object) => total + (object.alreadyCopied ?? 0), 0);
  const left = notAnonymized(copied, syncAnonymizes(config, mode));
  if (left === undefined) return '';
  return `; ${copied} record${copied === 1 ? '' : 's'} an earlier run copied left as ${
    copied === 1 ? 'it is' : 'they are'
  }, ${left}`;
}
