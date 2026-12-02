import { describe, expect, it } from 'vitest';
import type { EnvMaskResource } from '@sandforge/shared';

import {
  maskApplyLine,
  maskDryRunCount,
  maskDryRunLine,
  maskRunOfResource,
  maskWritten,
  type MaskDryRunAnswer,
} from './mask.js';

/*
 * A mask resource and the field history of what it masks: `purgeHistory`
 * relayed as the script's `--purge-history`; the plan saying what the history
 * keeps, and blocking a resource whose delete of it the user may not make.
 */

const SETS = {
  'contact-points': {
    name: 'contact-points',
    rules: [{ fieldPattern: 'Contact.Email', ruleType: 'fake' as const }],
  },
};

const resource: EnvMaskResource = { kind: 'mask', rules: 'contact-points', object: 'Contact' };

function runOf(over: Partial<EnvMaskResource> = {}) {
  const converted = maskRunOfResource('customers', { ...resource, ...over }, SETS);
  if ('refusals' in converted) throw new Error(converted.refusals.map((r) => r.message).join());
  return converted.run;
}

/** A dry run's answer whose coverage says what Contact's history keeps of Email. */
function dryAnswer(deletable: boolean, purgeHistory: boolean): MaskDryRunAnswer {
  return {
    tool: 'sandforge-dataops',
    command: 'dry-run',
    org: 'TGT',
    ...(purgeHistory ? { purgeHistory: true as const } : {}),
    posted: [
      {
        type: 'dataops:anonymize:coverage:response',
        payload: {
          objects: [{ objectApiName: 'Contact', count: 2 }],
          history: [
            {
              objectApiName: 'Contact',
              historyObject: 'ContactHistory',
              trackedFields: ['Email'],
              rows: 2,
              deletable,
            },
          ],
        },
      },
      {
        type: 'dataops:anonymize:preview:response',
        payload: {
          objects: [{ objectApiName: 'Contact', fields: ['Email'] }],
          fieldsNotFound: [],
        },
      },
    ],
  };
}

describe('a mask resource and field history', () => {
  it('relays purgeHistory as the script’s --purge-history in its dry run and its run, and fingerprints it not', () => {
    const run = runOf({ purgeHistory: true });
    expect(run.purgeHistory).toBe(true);
    const input = { target: 'TGT', run, rulesFile: '/r.json', store: '/s' };
    expect(maskDryRunLine(input)).toContain('--purge-history');
    expect(maskApplyLine(input)).toContain('--purge-history');
    expect(maskApplyLine({ ...input, run: runOf() })).not.toContain('--purge-history');
    expect(maskWritten(run)).toEqual(maskWritten(runOf()));
  });

  it('says in its plan what the history keeps of the fields it masks, and blocks it where the delete asked cannot be made', () => {
    const blocked = maskDryRunCount(dryAnswer(false, true));
    expect(blocked.refusal).toContain('Enable Delete from Field History');
    expect(blocked.refusalCodes).toEqual(['HISTORY_NOT_DELETABLE']);
    expect(blocked.notes?.[0]).toBe(
      'Contact: its field history (ContactHistory) keeps Email; 2 line(s) already hold their ' +
        'values for these records; a run adds a line per record and field it changes, the ' +
        'original value with it',
    );
  });

  it('says it and blocks nothing for a resource not asked to delete the history, or that may', () => {
    expect(maskDryRunCount(dryAnswer(false, false)).refusal).toBeUndefined();
    expect(maskDryRunCount(dryAnswer(false, false)).notes).toHaveLength(2);
    expect(maskDryRunCount(dryAnswer(true, true)).refusal).toBeUndefined();
  });
});
