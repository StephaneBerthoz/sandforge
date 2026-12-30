/**
 * A masking resumed on an org that shows its person accounts otherwise than
 * when the run began. A template of Contact rules masks Account too in an org
 * with person accounts, so the objects of a run are the org's to say; those of
 * a resume are its run's. Turned on since, the person accounts are left as
 * they are and their fields named; no longer shown to the user, those the run
 * masks cannot be read, and the resume waits for them.
 */

import type { AnonymizationTemplateRule } from '@sandforge/shared';

import { ACCOUNT } from '../../core/common/platformRecords.js';
import { resumeRefusals, type MaskedRun } from './maskingResume.js';
import { personAccountRules } from './personAccountMasking.js';

import type { RecognizedSince } from './recognizedSince.js';
import { NOTHING_TO_RESUME, type BegunOtherwise } from './resumeOffer.js';

/** The describe of an object, as far as its fields' names go. */
interface NamedFields {
  describe: (objectApiName: string) => Promise<{ fields: ReadonlyArray<{ name: string }> }>;
}

/**
 * What a resume leaves, the fields of the person accounts turned on since its
 * run began among it: those of Account the template's Contact rules mask.
 *
 * @param since - What the resume leaves besides them.
 */
export async function leavingPersonAccounts(
  since: RecognizedSince | undefined,
  rules: readonly AnonymizationTemplateRule[],
  org: NamedFields,
): Promise<RecognizedSince> {
  const held = new Set((await org.describe(ACCOUNT)).fields.map((f) => f.name.toLowerCase()));
  const named = personAccountRules(rules)
    .map((rule) => rule.fieldPattern)
    .filter((pattern) => held.has(pattern.slice(ACCOUNT.length + 1).toLowerCase()));
  return joinRecognizedSince(since, { recognizedSince: named });
}

/** Two accounts of what a resume leaves, as one: each field once. */
export function joinRecognizedSince(
  one: RecognizedSince | undefined,
  other: RecognizedSince | undefined,
): RecognizedSince {
  const fields = new Map(
    [...(one?.recognizedSince ?? []), ...(other?.recognizedSince ?? [])].map((field) => [
      field.toLowerCase(),
      field,
    ]),
  );
  const unread = one?.recognizedSinceUnread ?? other?.recognizedSinceUnread;
  return {
    ...(fields.size > 0 ? { recognizedSince: [...fields.values()] } : {}),
    ...(unread !== undefined ? { recognizedSinceUnread: unread } : {}),
  };
}

/**
 * The other plan a run may have begun with, and what a resume of it says.
 *
 * @param shown - Whether the org shows its person accounts now.
 * @param objects - The objects the run addresses when it shows them otherwise.
 */
export function begunOtherwise(
  shown: boolean,
  objects: readonly string[],
  rules: readonly AnonymizationTemplateRule[],
  org: NamedFields,
  run: MaskedRun,
): BegunOtherwise {
  return {
    objects,
    says: async () =>
      shown
        ? { leaves: await leavingPersonAccounts(undefined, rules, org) }
        : {
            refused: {
              code: NOTHING_TO_RESUME,
              message: resumeRefusals.personAccountsUnseen(run),
            },
          },
  };
}
