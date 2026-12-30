import { describe, expect, it } from 'vitest';

import { maskDryRunCount, maskRunCount, type MaskDryRunAnswer } from './mask.js';

/*
 * A mask resource over the emails of an org: Salesforce lets no one change one
 * sent or received. The plan says those a run leaves, and blocks a resource
 * with nothing else to mask; the run counts them apart from what another apply
 * would mask.
 */

const EMAILS_WAY = '--target TGT --objects EmailMessage --dry-run';

/** A dry run's answer over emails, `drafts` of them drafts and `sent` of them not. */
function dryAnswer(drafts: number, sent: number): MaskDryRunAnswer {
  return {
    tool: 'sandforge-dataops',
    command: 'dry-run',
    org: 'TGT',
    posted: [
      {
        type: 'dataops:anonymize:coverage:response',
        payload: {
          objects: [{ objectApiName: 'EmailMessage', count: drafts, neverChanged: sent }],
          ...(drafts === 0
            ? { nothingToChange: { code: 'RECORDS_NEVER_CHANGED', message: 'Nothing was masked.' } }
            : {}),
        },
      },
      {
        type: 'dataops:anonymize:preview:response',
        payload: {
          objects: [{ objectApiName: 'EmailMessage', fields: ['FromName'] }],
          fieldsNotFound: [],
        },
      },
    ],
  };
}

describe('a mask resource over emails', () => {
  it('counts the drafts, and says the emails it leaves with what can be done of them', () => {
    const read = maskDryRunCount(dryAnswer(1, 2));
    expect(read).toMatchObject({ total: 1 });
    expect(read.refusal).toBeUndefined();
    expect(read.notes?.[0]).toBe(
      'EmailMessage: not masked: 2 email record(s) sent or received, which Salesforce lets no ' +
        'one change',
    );
    expect(read.notes?.[1]).toContain(EMAILS_WAY);
  });

  it('blocks a resource with nothing to mask but emails sent or received, under the code its run is refused with', () => {
    const read = maskDryRunCount(dryAnswer(0, 2));
    expect(read.refusal).toBe('Nothing was masked.');
    expect(read.refusalCodes).toEqual(['RECORDS_NEVER_CHANGED']);
    expect(read.notes).toBeUndefined();
  });

  it('reads of a run the records no one may change, among those it did not mask', () => {
    const counted = maskRunCount({
      tool: 'sandforge-dataops',
      command: 'run',
      org: 'TGT',
      posted: [
        {
          type: 'dataops:anonymize:response',
          payload: {
            status: 'partial',
            objects: [
              {
                objectApiName: 'EmailMessage',
                total: 1,
                processed: 1,
                failed: 0,
                notMasked: 2,
                neverChanged: 2,
              },
            ],
          },
        },
      ],
    });
    expect(counted.objects).toEqual([
      { object: 'EmailMessage', masked: 1, refused: 0, notMasked: 2, neverChanged: 2 },
    ]);
  });
});
