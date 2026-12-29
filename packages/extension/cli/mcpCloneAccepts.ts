/**
 * What the clone tools of the MCP server (`clone_record`, `clone_records`,
 * `clone_org_plan`) accept of a write, each flag of `sandforge clone` a
 * refusal names with the parameter it stands for, so that the three take the
 * same; and what they say of the copies an earlier clone left.
 */

import { z } from 'zod';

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

/** What `--remove`, which that refusal names, is to a tool that writes a clone. */
export const CLONE_REMOVE_WORDS =
  'is run_remove, with module "forge", the target and the journal above: preview: true first ' +
  'says what it would delete.';
