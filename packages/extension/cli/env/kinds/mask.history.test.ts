import { describe, expect, it } from 'vitest';
import type { EnvMaskResource } from '@sandforge/shared';

import {
  maskApplyLine,
  maskDryRunCount,
  maskDryRunLine,
  maskRunOfResource,
  maskVerifiedShort,
  maskWritten,
  type MaskDryRunAnswer,
} from './mask.js';

/*
 * A mask resource and the field history of what it masks: `purgeHistory`
 * relayed as the script's `--purge-history`; the plan saying what the history
 * keeps, and blocking a resource whose delete of it the user may not make.
 * And the posts of their feed, with `purgeCommentedPosts` for those people
 * commented on.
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

describe('a mask resource and the feed', () => {
  /** The same answer, saying what the feed of the contacts holds. */
  function feedAnswer(asked: Pick<MaskDryRunAnswer, 'purgeHistory' | 'purgeCommentedPosts'>) {
    const answer = dryAnswer(true, false);
    const coverage = answer.posted![0]!;
    coverage.payload!['history'] = [
      {
        ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
        ...{ trackedFields: ['LastName'], rows: 3, commented: 1, deletable: true },
      },
    ];
    return { ...answer, ...asked };
  }

  it('relays purgeCommentedPosts beside purgeHistory, and fingerprints neither', () => {
    const run = runOf({ purgeHistory: true, purgeCommentedPosts: true });
    const input = { target: 'TGT', run, rulesFile: '/r.json', store: '/s' };
    expect(maskDryRunLine(input)).toContain('--purge-commented-posts');
    expect(maskApplyLine(input)).toContain('--purge-commented-posts');
    expect(maskApplyLine({ ...input, run: runOf({ purgeHistory: true }) })).not.toContain(
      '--purge-commented-posts',
    );
    expect(maskWritten(run)).toEqual(maskWritten(runOf()));
  });

  it('says in its plan the posts that hold a value of the fields it masks, and what becomes of those people commented on', () => {
    const asked = maskDryRunCount(feedAnswer({ purgeHistory: true }));
    expect(asked.refusal).toBeUndefined();
    expect(asked.notes?.[0]).toBe(
      'Contact: the feed of its records (ContactFeed) keeps LastName; 3 post(s) already hold ' +
        'their values for these records, 1 of them commented on by people',
    );
    expect(asked.notes?.join(' ')).toContain('those people commented on are kept');
    const both = maskDryRunCount(feedAnswer({ purgeHistory: true, purgeCommentedPosts: true }));
    expect(both.notes?.join(' ')).toContain('deletes those people commented on too');
  });

  it('says the posts a verification found among what makes a masking partial', () => {
    const attestation = {
      totals: { valuesLeft: 0, foundElsewhere: 0, historyLeft: 0, feedLeft: 3 },
    };
    const short = maskVerifiedShort({ verdict: 'left', attestation } as never);
    expect(short).toContain('3 post(s) of the feed still holding one');
    expect(short).toContain('personal data is still in the org');
  });
});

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
