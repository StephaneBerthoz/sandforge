/**
 * What the clone tools of the MCP server (`clone_record`, `clone_records`,
 * `clone_org_plan`) accept of a write, each flag of `sandforge clone` a
 * refusal names with the parameter it stands for, so that the three take the
 * same; and what they say of the copies an earlier clone left.
 */

import { REPLAY_MAX_OBJECTS } from '@sandforge/shared';
import { z } from 'zod';

import {
  ACCEPT_UNREAD_CLASSIFICATION,
  acceptUnreadWords,
} from '../src/core/precheck/unreadClassification.js';

/** The flags a refusal of a clone names, and the parameter each stands for. */
export const CLONE_ACCEPT_FLAGS = {
  '--accept-automation': 'acceptAutomation',
  '--accept-emails': 'acceptEmails',
  '--mute-automation': 'muteAutomation',
  '--accept-second-copy': 'acceptSecondCopy',
} as const;

/** The parameter of the three tools that answers for a second copy. */
export function acceptSecondCopy(): z.ZodOptional<z.ZodBoolean> {
  return z
    .boolean()
    .optional()
    .describe(
      'Write although the last clone between the two orgs copied these records and the target ' +
        'still holds its copies: they are there twice then. Only once the person using you has ' +
        'agreed to it; run_remove with module "forge" and the journal the refusal names deletes ' +
        'the first copies instead.',
    );
}

/** The parameter of the three tools that answers for objects whose classification is not read. */
export function acceptUnreadClassification(): z.ZodOptional<z.ZodArray<z.ZodString>> {
  return z
    .array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/, 'an object API name'))
    .min(1)
    .max(REPLAY_MAX_OBJECTS)
    .optional()
    .describe(
      'Of a clone that anonymizes, write these objects, by API name, although the source org did ' +
        'not say how it classifies their fields: a field it alone classifies as personal in Setup ' +
        'is then written as read. Only once the person using you has accepted it for the objects ' +
        'the refusal names; the permission View Setup and Configuration, given to the user the ' +
        'source is read as, has such a field anonymized instead.',
    );
}

/** The acceptances of a write, as the parameters of a tool give them. */
interface Accepted {
  acceptAutomation?: boolean | undefined;
  acceptEmails?: boolean | undefined;
  muteAutomation?: boolean | undefined;
  acceptStaging?: boolean | undefined;
  acceptSecondCopy?: boolean | undefined;
  acceptUnreadClassification?: string[] | undefined;
}

/** The acceptances of a write, as its script's line takes them. */
export function accordLine(args: Accepted): string[] {
  return [
    ...(args.acceptAutomation === true ? ['--accept-automation'] : []),
    ...(args.acceptEmails === true ? ['--accept-emails'] : []),
    ...(args.muteAutomation === true ? ['--mute-automation'] : []),
    ...(args.acceptStaging === true ? ['--accept-staging'] : []),
    ...(args.acceptSecondCopy === true ? ['--accept-second-copy'] : []),
    ...(args.acceptUnreadClassification !== undefined
      ? acceptUnreadWords(args.acceptUnreadClassification)
      : []),
  ];
}

/** The acceptances a plan was asked with, by the parameters that gave them. */
export function acceptedOf(args: Accepted & { checkpointFirst?: unknown }): string[] {
  return [
    ...(args.acceptAutomation === true ? ['acceptAutomation'] : []),
    ...(args.acceptEmails === true ? ['acceptEmails'] : []),
    ...(args.muteAutomation === true ? ['muteAutomation'] : []),
    ...(args.acceptStaging === true ? ['acceptStaging'] : []),
    ...(args.acceptSecondCopy === true ? ['acceptSecondCopy'] : []),
    ...(args.acceptUnreadClassification !== undefined ? ['acceptUnreadClassification'] : []),
    ...(args.checkpointFirst !== undefined ? ['checkpointFirst'] : []),
  ];
}

/** What `--remove`, which that refusal names, is to a tool that writes a clone. */
export const CLONE_REMOVE_WORDS =
  'is run_remove, with module "forge", the target and the journal above: preview: true first ' +
  'says what it would delete.';

/** What stands, in the three tools, for the flags a refusal of a clone names that no `true` gives. */
export const CLONE_NAMED = {
  '--remove': CLONE_REMOVE_WORDS,
  [ACCEPT_UNREAD_CLASSIFICATION]:
    "is this tool's acceptUnreadClassification: those objects, by API name, in a list. Give it " +
    'only once the person using you has accepted that a field the source org alone classifies as ' +
    'personal is written there as read.',
} as const;
