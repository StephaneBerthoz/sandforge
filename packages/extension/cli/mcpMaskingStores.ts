/**
 * The other folders `sandforge dataops` keeps maskings in, as the tools that
 * give values back take them: `run_remove` of a Sync run, `checkpoint_rewind`,
 * `checkpoint_undo` and `empty_undo`, with its preview. What each says of
 * where it looks names the flag of its script (`maskingStores.ts`).
 */

import { z } from 'zod';

import { MASKING_STORE } from './maskingStores.js';

/** The folders one call names, at most. */
const MOST_STORES = 20;

/**
 * The parameter that names them.
 *
 * @param on - What of the tool it goes with, when that is not all of it: 'module "sync" only: '.
 */
export function maskingStoresParam(on = ''): z.ZodOptional<z.ZodArray<z.ZodString>> {
  return z
    .array(
      z
        .string()
        .min(1)
        .max(4096)
        .regex(/^[^-\r\n][^\r\n]*$/, 'one line, not starting with "-"'),
    )
    .min(1)
    .max(MOST_STORES)
    .optional()
    .describe(
      `${on}the folders sandforge dataops keeps maskings in beside its own, those its --store ` +
        'named: a masking left stopped there is told of the values given back, and masks them ' +
        'again once resumed. maskingStores in the answer names every folder read. A relative ' +
        'path is read from where the server was started. The person using you names them.',
    );
}

/** What stands, in those tools, for the flag their script's lines name. */
export const MASKING_STORES_NAMED: Readonly<Record<string, string>> = {
  [MASKING_STORE]:
    "is this tool's maskingStores: the folders, beside the one read, that the person using you " +
    'gave sandforge dataops with --store.',
};

/** The flags of a script's line that name them. */
export function maskingStoresLine(args: { maskingStores?: string[] | undefined }): string[] {
  return (args.maskingStores ?? []).flatMap((store) => [MASKING_STORE, store]);
}
