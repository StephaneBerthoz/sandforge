/**
 * What the server's emptying tools — `empty_preview`, `empty_run` and
 * `empty_undo` — say of the flags the lines of `sandforge-empty` name, and of
 * the undo an emptying offers.
 */

import { MASKING_STORES_NAMED } from './mcpMaskingStores.js';

/** The flags an undo's lines name, and the parameters each stands for. */
export const EMPTY_UNDO_FLAGS: Readonly<Record<string, string>> = {
  '--accept-automation': 'acceptAutomation',
  '--accept-emails': 'acceptEmails',
  '--mute-automation': 'muteAutomation',
};

/** The same of an emptying's. */
export const EMPTY_FLAGS: Readonly<Record<string, string>> = {
  ...EMPTY_UNDO_FLAGS,
  '--accept-no-undo': 'acceptNoUndo',
  '--accept-people-active': 'acceptPeopleActive',
  '--accept-staging': 'acceptStaging',
};

/** What stands for the flags of an emptying's lines that take a run, or a folder of maskings. */
export const EMPTY_RUN_NAMED: Readonly<Record<string, string>> = {
  '--undo': 'is empty_undo, with the run the line names: it brings back what that run deleted.',
  '--resume': "is empty_run's resume, with the run the line names: it takes that run up.",
  ...MASKING_STORES_NAMED,
};

/** The undo an emptying offers, as the call that brings its records back. */
export function emptyUndoHint(answer: unknown): string[] {
  if (typeof answer !== 'object' || answer === null) return [];
  const { result } = answer as { result?: { runId?: unknown; undo?: { offered?: unknown } } };
  return typeof result?.runId === 'string' && result.runId !== '' && result.undo?.offered === true
    ? [
        `empty_undo with run "${result.runId}" brings back what it deleted while the recycle bin ` +
          'holds it, as long as no other emptying of the org follows.',
      ]
    : [];
}
