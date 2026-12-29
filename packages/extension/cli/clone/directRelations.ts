/**
 * What a clone's summary prints of the relations it linked to the direct one
 * the platform makes of a contact with its own account, and what its `--json`
 * keeps of them.
 */
import type { ForgeDirectRelations } from '@sandforge/shared';
import { ACCOUNT_CONTACT_RELATION } from '../../src/core/common/platformRecords.js';
import { forgeDirectRelationsWords } from '../../src/modules/forge/stages/DirectRelations.js';

export { directRelationsKept } from '../../src/modules/forge/stages/DirectRelations.js';

/** The lines of the summary, under the object's name: nothing when the run had nothing to give any. */
export function directRelationsText(summary: { directRelations?: ForgeDirectRelations }): string[] {
  const words = forgeDirectRelationsWords(summary.directRelations);
  return words.length > 0
    ? ['', `${ACCOUNT_CONTACT_RELATION}:`, ...words.map((line) => `  ${line}`)]
    : [];
}
