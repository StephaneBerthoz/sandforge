import { describe, expect, it } from 'vitest';
import { actsNotConfirmed, notConfirmedWords } from './runConfirmation.js';

const STEPS = [
  { id: 'mask', name: 'Mask the contacts', type: 'anonymize', config: { orgId: 'org-uat' } },
  { id: 'copy', name: 'Nightly copy', type: 'sync', config: { configId: 'cfg' } },
];
const deleting = { targetOrgId: 'org-uat', mode: 'delta', propagateDeletes: true };

describe('a run of a pipeline a person starts', () => {
  it('waits on a word for each step that writes over or deletes', () => {
    expect(actsNotConfirmed(STEPS, undefined, () => deleting).map((each) => each.step)).toEqual([
      'Mask the contacts',
      'Nightly copy',
    ]);
  });

  it('names the step the question did not: a Sync configuration made to delete since', () => {
    expect(actsNotConfirmed(STEPS, ['mask'], () => ({ ...deleting, mode: 'full' }))).toEqual([]);
    expect(actsNotConfirmed(STEPS, ['mask'], () => deleting).map((each) => each.stepId)).toEqual([
      'copy',
    ]);
  });

  it('says which steps, and to answer the question', () => {
    const [mask, copy] = actsNotConfirmed(STEPS, undefined, () => deleting);
    expect(notConfirmedWords('Nightly', [mask])).toBe(
      'The pipeline "Nightly" was not run: its step "Mask the contacts" writes over records or ' +
        'deletes some, and nobody agreed to it. Run it again, and answer the question it asks first.',
    );
    expect(notConfirmedWords('Nightly', [mask, copy])).toContain(
      'its steps "Mask the contacts", "Nightly copy" write over records or delete some',
    );
  });
});
