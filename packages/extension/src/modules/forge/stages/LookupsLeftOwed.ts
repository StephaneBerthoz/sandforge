/**
 * What a run says and keeps of the lookups its second pass does not fill in:
 * those the target would not say were still empty, which stay owed, and those
 * someone set since their record was created, which stay as they are
 * (`fillWhereLeft`).
 */
import type { ForgeLookupsOwed } from '@sandforge/shared';
import { SET_SINCE } from '../../../core/common/fillWhereLeft.js';
import type { ExecutionObjectError } from '../ForgeExecutor.js';
import type { ForgeRunStore } from '../ForgeRunStore.js';
import type { CycleFkPatchInput } from './CycleFkPatcher.js';
import { recordsOwing } from './lookupsOwed.js';

/** What a second pass tells the run of the lookups refused it, or set by someone since. */
export type ToldOfRefused = Pick<
  CycleFkPatchInput,
  | 'onRefusedByFilter'
  | 'onRefused'
  | 'leftOut'
  | 'target'
  | 'onSetSince'
  | 'onLeftAsSet'
  | 'onWhoseNotKnown'
>;

/**
 * What a second pass has `store` keep of the lookups someone set since, owed
 * no more, and of those that name another record nothing says whose, still
 * owed. Nothing of a run that keeps no journal.
 */
export function leftAsSetIn(
  store: Pick<ForgeRunStore, 'leftAsSet' | 'namesAnother'> | undefined,
): Pick<CycleFkPatchInput, 'onLeftAsSet' | 'onWhoseNotKnown'> {
  if (!store) return {};
  return {
    onLeftAsSet: (_objectApiName, update) => {
      for (const field of Object.keys(update)) {
        if (field !== 'Id') store.leftAsSet(String(update['Id']), field);
      }
    },
    onWhoseNotKnown: (id, field) => store.namesAnother(id, field),
  };
}

/** A note on a field someone set of records the run wrote, which counts none as failed. */
const setSinceNote = (of: ForgeLookupsOwed, message: string): ExecutionObjectError => ({
  objectApiName: of.objectApiName,
  stage: 'scope',
  failedCount: 0,
  attemptedCount: 0,
  samples: [{ recordSummary: `${recordsOwing(of)}: ${of.field}`, messages: [message] }],
});

/** The note on a lookup someone set since the run left it empty. */
export function setByOthersNote(lookup: ForgeLookupsOwed): ExecutionObjectError {
  return {
    ...setSinceNote(lookup, 'Set to another record since the run left it empty: left as it is.'),
    lookupsSetSince: [lookup],
  };
}

/** The note on a field that is no lookup, a status for one, someone set since the run wrote its record. */
export function valueSetByOthersNote(field: ForgeLookupsOwed): ExecutionObjectError {
  return { ...setSinceNote(field, SET_SINCE), valuesSetSince: [field] };
}
