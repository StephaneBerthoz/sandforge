import { describe, expect, it } from 'vitest';

import {
  maskDryRunCount,
  maskRunCount,
  shownMaskAnswer,
  type MaskDryRunAnswer,
  type MaskRunAnswer,
} from './mask.js';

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

  it('says in the plan the tasks and emails tied to what it masks, with the line that masks them', () => {
    const answer = dryAnswer(0, 0);
    const [coverage] = answer.posted;
    coverage!.payload = {
      objects: [{ objectApiName: 'Contact', count: 2 }],
      tied: [
        { objectApiName: 'Task', records: 12 },
        { objectApiName: 'EmailMessage', records: 40, atLeast: true, neverChanged: true },
      ],
    };
    const [note, ...others] = maskDryRunCount(answer).notes ?? [];
    expect(others).toEqual([]);
    expect(note).toContain('which keep what they hold');
    expect(note).toContain('12 Task, at least 40 EmailMessage');
    expect(note).toContain('sandforge dataops anonymize --org TGT --anonymize-everything');
    expect(note).toContain(EMAILS_WAY);
    // Nothing is masked yet, nor will be where nothing is selected.
    expect(note).not.toContain('restore the values');
    coverage!.payload = { ...coverage!.payload, objects: [{ objectApiName: 'Contact', count: 0 }] };
    expect(maskDryRunCount(answer).notes).toBeUndefined();
  });

  it('has the values it kept put back first where the run masked some, never where the org refused all', () => {
    const noteOf = (more: object) =>
      maskRunCount({
        tool: 'sandforge-dataops',
        command: 'run',
        org: 'TGT',
        posted: [
          {
            type: 'dataops:anonymize:response',
            payload: { objects: [], tied: [{ objectApiName: 'Task', records: 3 }], ...more },
          },
        ],
      }).notes?.join('\n');
    expect(noteOf({ status: 'partial' })).toContain('restore the values it kept first');
    const refused = noteOf({ status: 'failure', wroteNothing: true });
    expect(refused).toContain('3 Task');
    expect(refused).not.toContain('restore the values');
  });

  it('counts the records of another object the org refused any change of, under its code, and names none', () => {
    const answer: MaskRunAnswer = {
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
                objectApiName: 'Task',
                total: 3,
                processed: 2,
                failed: 1,
                notMasked: 1,
                notAllowed: { records: 1, codes: ['INVALID_OPERATION'], ids: ['00T0'] },
              },
            ],
          },
        },
      ],
    };
    const notAllowed = { records: 1, codes: ['INVALID_OPERATION'] };
    expect(maskRunCount(answer).objects).toEqual([
      { object: 'Task', masked: 2, refused: 1, notMasked: 1, notAllowed },
    ]);
    const [shown] = shownMaskAnswer(answer).posted;
    expect(shown?.payload?.['objects']).toMatchObject([{ notAllowed }]);
    expect(JSON.stringify(shown)).not.toContain('00T0');
  });
});
