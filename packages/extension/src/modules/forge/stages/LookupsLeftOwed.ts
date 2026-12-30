/**
 * What a run says and keeps of the lookups its second pass does not fill in:
 * those the target would not say were still empty, which stay owed, and those
 * someone set since their record was created, which stay as they are
 * (`fillWhereLeft`).
 */
import type { ForgeLookupsOwed } from '@sandforge/shared';
import type { ExecutionObjectError } from '../ForgeExecutor.js';
import type { ForgeRunStore } from '../ForgeRunStore.js';
import type { CycleFkPatchInput } from './CycleFkPatcher.js';
import { recordsOwing } from './lookupsOwed.js';

/**
 * What a second pass has `store` keep of the lookups someone set since, owed
 * no more. Nothing of a run that keeps no journal.
 */
export function leftAsSetIn(
  store: Pick<ForgeRunStore, 'leftAsSet'> | undefined,
): Pick<CycleFkPatchInput, 'onLeftAsSet'> {
  if (!store) return {};
  return {
    onLeftAsSet: (_objectApiName, update) => {
      for (const field of Object.keys(update)) {
        if (field !== 'Id') store.leftAsSet(String(update['Id']), field);
      }
    },
  };
}

/** Why a lookup the target would not say was still empty was not set. */
export function notSaidWhy(why: string): string {
  return (
    `The target did not say whether it is still empty (${why}): it was not set, which could ` +
    'have written over what someone set since.'
  );
}

/** The note on a lookup someone set since the run left it empty. */
export function setByOthersNote(lookup: ForgeLookupsOwed): ExecutionObjectError {
  return {
    objectApiName: lookup.objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [
      {
        recordSummary: `${recordsOwing(lookup)}: ${lookup.field}`,
        messages: ['Set to another record since the run left it empty: left as it is.'],
      },
    ],
    lookupsSetSince: [lookup],
  };
}
