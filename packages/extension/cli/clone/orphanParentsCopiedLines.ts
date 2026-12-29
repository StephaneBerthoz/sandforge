/**
 * What a clone says, as it ends, of the parents it brought along from outside
 * the run (`--expand-orphans`): records of objects, and of people, its line
 * never named.
 */

import type { ForgeOrphanParentsCopied } from '@sandforge/shared';

/** The line, after a blank one: `brought along as missing parents: Contact 1`; nothing when none was. */
export function orphanParentsCopiedLines(
  { orphanParentsCopied = [] }: { orphanParentsCopied?: readonly ForgeOrphanParentsCopied[] },
  dryRun = false,
): string[] {
  if (orphanParentsCopied.length === 0) return [];
  const named = orphanParentsCopied.map(({ objectApiName, rows }) => `${objectApiName} ${rows}`);
  return [
    '',
    `${dryRun ? 'would be brought' : 'brought'} along as missing parents: ${named.join(', ')} ` +
      `(from outside the run, counted with the records ${dryRun ? 'it would create' : 'it created'})`,
  ];
}
