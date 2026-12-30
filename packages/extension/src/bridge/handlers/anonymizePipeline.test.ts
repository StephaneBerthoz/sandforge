import { describe, expect, it } from 'vitest';

import type { MaskingVerification } from '@sandforge/shared';

import {
  PIPELINE_MASKING_REFUSAL,
  historyPlanWords,
  historyStillHeld,
  pipelineMaskingAsked,
  pipelineMaskingTierRefusal,
  verificationWords,
} from './anonymizePipeline.js';
import { PIPELINE_SEED_REFUSAL } from './seedPipeline.js';

/** The templates the tests know: one that ships, and nothing else. */
const shipped = (templateId: string): boolean => templateId === 'tpl-gdpr-standard';

describe('pipelineMaskingTierRefusal', () => {
  it('refuses a production org whatever the Approval step answered', () => {
    for (const approved of [true, false]) {
      const refusal = pipelineMaskingTierRefusal('production', { approved }, 'my-org');
      expect(refusal?.code).toBe(PIPELINE_MASKING_REFUSAL.production);
      expect(refusal?.message).toMatch(/^my-org is a production org.*Nothing was masked\.$/);
    }
  });

  it('refuses a sandbox marked Staging that no Approval approved, and lets it through once one did', () => {
    expect(pipelineMaskingTierRefusal('staging', { approved: false }, 'uat')?.code).toBe(
      PIPELINE_MASKING_REFUSAL.needsApproval,
    );
    expect(pipelineMaskingTierRefusal('staging', { approved: true }, 'uat')).toBeUndefined();
  });

  it('lets a Developer Edition or a scratch org through with no Approval', () => {
    expect(pipelineMaskingTierRefusal('development', { approved: false }, 'dev')).toBeUndefined();
    expect(pipelineMaskingTierRefusal('scratch', { approved: false }, 'scratch')).toBeUndefined();
  });

  it("refuses with the codes a pipeline's Seed is refused with, so the page words both alike", () => {
    expect(PIPELINE_MASKING_REFUSAL.orgUnknown).toBe(PIPELINE_SEED_REFUSAL.orgUnknown);
    expect(PIPELINE_MASKING_REFUSAL.production).toBe(PIPELINE_SEED_REFUSAL.production);
    expect(PIPELINE_MASKING_REFUSAL.needsApproval).toBe(PIPELINE_SEED_REFUSAL.needsApproval);
  });
});

describe('pipelineMaskingAsked', () => {
  const asked = (request: Partial<Parameters<typeof pipelineMaskingAsked>[0]> = {}) =>
    pipelineMaskingAsked({ orgId: 'org-1', templateId: 'tpl-gdpr-standard', ...request }, shipped);

  it('asks for a snapshot whatever the step says, with the object and the condition it holds to', () => {
    expect(asked({ object: 'Contact', where: " LastName LIKE 'A%' " })).toEqual({
      asked: {
        orgId: 'org-1',
        templateId: 'tpl-gdpr-standard',
        objects: ['Contact'],
        where: "LastName LIKE 'A%'",
        snapshot: true,
      },
    });
    expect(asked()).toEqual({
      asked: { orgId: 'org-1', templateId: 'tpl-gdpr-standard', snapshot: true },
    });
  });

  it('asks the run to delete the field history only when the step does', () => {
    expect(asked({ purgeHistory: true })).toEqual({
      asked: {
        orgId: 'org-1',
        templateId: 'tpl-gdpr-standard',
        snapshot: true,
        purgeHistory: true,
      },
    });
    expect(asked({ purgeHistory: false })).toEqual({
      asked: { orgId: 'org-1', templateId: 'tpl-gdpr-standard', snapshot: true },
    });
  });

  it('refuses a step given retries, and takes the same step given none', () => {
    const refused = asked({ retries: 1 });
    expect('refusal' in refused && refused.refusal.code).toBe(PIPELINE_MASKING_REFUSAL.retries);
    expect('asked' in asked({ retries: 0 })).toBe(true);
  });

  it('refuses a condition with no object, and takes the same condition with one', () => {
    const refused = asked({ where: "LastName LIKE 'A%'" });
    expect('refusal' in refused && refused.refusal.code).toBe(
      PIPELINE_MASKING_REFUSAL.filterNeedsObject,
    );
    expect('asked' in asked({ where: "LastName LIKE 'A%'", object: 'Contact' })).toBe(true);
    // A blank condition filters nothing, as on the page.
    expect('asked' in asked({ where: '  ' })).toBe(true);
  });

  it('refuses a condition the page would refuse, one that goes on past the filter', () => {
    const refused = asked({ object: 'Contact', where: "LastName LIKE 'A%' LIMIT 1" });
    expect('refusal' in refused && refused.refusal.code).toBe(PIPELINE_MASKING_REFUSAL.invalid);
    expect('refusal' in refused && refused.refusal.message).toMatch(/^The masking step is not/);
  });

  it('refuses a template neither shipped nor saved, and takes one that is', () => {
    const refused = asked({ templateId: 'tpl-deleted' });
    expect('refusal' in refused && refused.refusal.code).toBe(
      PIPELINE_MASKING_REFUSAL.templateMissing,
    );
    expect('refusal' in refused && refused.refusal.message).toContain('tpl-deleted');
  });
});

describe('historyPlanWords', () => {
  const SETUP = 'In Setup, do the two gestures.';
  const NONE = { purgeHistory: false, purgeCommentedPosts: false };
  const HISTORY = { ...NONE, purgeHistory: true };
  const contact = {
    objectApiName: 'Contact',
    historyObject: 'ContactHistory',
    trackedFields: ['Email', 'Phone'],
    rows: 2_000,
    atLeast: true as const,
    deletable: true,
  };

  it('says the fields kept, the lines already holding their values, and what the step does with them', () => {
    expect(historyPlanWords([contact], NONE, SETUP)).toBe(
      "Contact's field history (ContactHistory) keeps Email, Phone, at least 2000 line(s) " +
        'already holding their values for these records: the masking adds a line per record and ' +
        'field it changes, the original value with it. purgeHistory would delete those lines of ' +
        'the records it masks, for good.',
    );
    expect(historyPlanWords([contact], HISTORY, SETUP)).toContain(
      'The step deletes those lines of the records it masks, for good, as it goes.',
    );
  });

  it('gives the two gestures where the user may not delete, and nothing to delete for a field tracked without its value', () => {
    expect(historyPlanWords([{ ...contact, deletable: false }], NONE, SETUP)).toContain(
      'They cannot be deleted by this user: In Setup, do the two gestures.',
    );
    const bare = historyPlanWords(
      [{ ...contact, trackedFields: [], withoutValue: ['Description'], deletable: false }],
      NONE,
      SETUP,
    );
    expect(bare).toContain('Description is tracked without its value: those lines hold none.');
    expect(bare).not.toContain('cannot be deleted');
    expect(historyPlanWords(undefined, HISTORY, SETUP)).toBe('');
  });

  const feed = {
    objectApiName: 'Contact',
    historyObject: 'ContactFeed',
    feed: true as const,
    trackedFields: ['FirstName'],
    rows: 5,
    commented: 2,
    deletable: true,
  };

  it('says the posts of the feed that already hold their values, and that the masking makes none', () => {
    expect(historyPlanWords([feed], NONE, SETUP)).toBe(
      "Contact's feed (ContactFeed), 5 post(s) already holding values of FirstName for these " +
        'records, 2 of them commented on by people: the masking asks for no post of what it ' +
        'writes; one is made all the same of a followed text of 255 ' +
        'characters or fewer it redacts, of a value that holds a control character, and of ' +
        'every record where the org refuses its SOAP API to the session. purgeHistory ' +
        'would delete those posts of the records it masks, for good.',
    );
    expect(historyPlanWords([{ ...feed, rows: 0, commented: 0 }], NONE, SETUP)).toBe('');
  });

  it('says those people commented on kept, until the step asks for them too', () => {
    expect(historyPlanWords([feed], HISTORY, SETUP)).toContain(
      'Those people commented on are kept: purgeCommentedPosts deletes them too',
    );
    const both = historyPlanWords([feed], { ...HISTORY, purgeCommentedPosts: true }, SETUP);
    expect(both).toContain('The step deletes those posts');
    expect(both).not.toContain('are kept');
    expect(historyPlanWords([{ ...feed, deletable: false }], HISTORY, SETUP)).toContain(
      '"Moderate Chatter"',
    );
  });
});

describe('historyStillHeld', () => {
  const run = (patch: Record<string, unknown>) => ({
    purge: true,
    objects: [
      {
        objectApiName: 'Contact',
        historyObject: 'ContactHistory',
        trackedFields: ['Email'],
        deleted: 4,
        refused: 0,
        left: 0,
        ...patch,
      },
    ],
  });

  it('says nothing of a purge that left no value, nor of a run not asked to purge', () => {
    expect(historyStillHeld(run({}))).toBeUndefined();
    expect(historyStillHeld(undefined)).toBeUndefined();
    expect(historyStillHeld({ ...run({ left: 3 }), purge: false })).toBeUndefined();
  });

  it('says what a purge left: refused, counted after, not reached, or not said by the org', () => {
    expect(historyStillHeld(run({ refused: 1, left: 1, notReached: 2 }))).toBe(
      'its field history still holds values it masked: 1 refused by the org, 1 left, the ' +
        'history of 2 masked record(s) not reached',
    );
    expect(historyStillHeld(run({ unread: 'INSUFFICIENT_ACCESS' }))).toContain(
      'the org said: INSUFFICIENT_ACCESS',
    );
  });

  it('says not known what the org would not read, not that values are held', () => {
    const unread = { left: undefined, notRead: 3, unread: 'QUERY_TIMEOUT' };
    expect(historyStillHeld(run(unread))).toBe(
      'whether its field history still holds a value it masked is not known for 3 masked ' +
        'record(s); the org said: QUERY_TIMEOUT',
    );
    expect(historyStillHeld(run({ ...unread, left: 1 }))).toBe(
      'its field history still holds values it masked: 0 refused by the org, 1 left, and whether ' +
        'its field history still holds a value it masked is not known for 3 masked record(s); ' +
        'the org said: QUERY_TIMEOUT',
    );
  });

  it('says the posts of the feed apart, those people commented on with what deletes them', () => {
    const feed = run({ feed: true, historyObject: 'ContactFeed', left: 2, commented: 2 });
    expect(historyStillHeld(feed)).toBe(
      'its feed still holds values it masked: 0 refused by the org, 2 left, 2 of them posts ' +
        'people commented on, which purgeCommentedPosts deletes too',
    );
    const both = historyStillHeld({
      purge: true,
      objects: [...run({ left: 1 }).objects, ...feed.objects],
    });
    expect(both).toContain(
      'its field history still holds values it masked: 0 refused by the org, 1 left. And its feed',
    );
  });
});

describe('verificationWords', () => {
  const clean: MaskingVerification = {
    verificationId: 'v-1',
    backupId: 'set-1',
    from: 'slices',
    org: { name: 'dev' },
    rules: [],
    objects: [],
    totals: {
      kept: 1,
      verified: 1,
      valuesLeft: 0,
      foundElsewhere: 0,
      gone: 0,
      notRead: 0,
      notKept: 0,
      historyLeft: 0,
    },
    reads: { requests: 2, maxRequests: 1000, stoppedAtBound: false, durationMs: 10 },
    verdict: 'clean',
    verifiedAt: '2026-12-02T00:00:00.000Z',
    history: [{ objectApiName: 'Contact', notTracked: true }],
  };

  it('says a clean verification of a set of slices, and no history line when no object keeps one', () => {
    expect(verificationWords(clean)).toBe(
      'Verified against the set of slices set-1: no value left, 1 of 1 record read again.',
    );
  });

  it('says the feed read beside the history, and the posts that still hold a value', () => {
    const feed = { objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true as const };
    const history = { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 0 };
    const none = { ...feed, left: 0 };
    expect(verificationWords({ ...clean, history: [none] })).toContain(
      ', and no post of the feed holds one.',
    );
    expect(verificationWords({ ...clean, history: [history, none] })).toContain(
      ', and no line of field history or post of the feed holds one.',
    );
    expect(
      verificationWords({ ...clean, verdict: 'left', history: [history, { ...feed, left: 3 }] }),
    ).toContain('3 posts of ContactFeed still hold a value of a masked field');
    expect(
      verificationWords({
        ...clean,
        verdict: 'incomplete',
        history: [history, { ...feed, unread: 'MAX_REQUESTS' }],
      }),
    ).toContain('the feed of Contact not read (MAX_REQUESTS)');
  });

  it('says why a verification is incomplete: the bound reached, the history not read', () => {
    expect(
      verificationWords({
        ...clean,
        verdict: 'incomplete',
        totals: { ...clean.totals, verified: 0, notRead: 1 },
        reads: { ...clean.reads, stoppedAtBound: true },
        history: [{ objectApiName: 'Contact', unread: 'BOUND' }],
      }),
    ).toBe(
      'Verified against the set of slices set-1: no value found left, but 0 of 1 record were ' +
        'read again — 1 not read (the bound of 1000 requests came first), the field history of ' +
        'Contact not read (BOUND).',
    );
  });

  it('says of a snapshot the records its run left for want of a copy, and of slices those none kept', () => {
    const left = {
      ...clean,
      verdict: 'incomplete' as const,
      totals: { ...clean.totals, notKept: 2 },
    };

    expect(verificationWords({ ...left, from: 'snapshot', backupId: 'run-1-snapshot' })).toBe(
      'Verified against the snapshot run-1-snapshot: no value found left, but 1 of 1 record were ' +
        'read again — 2 more records left as they were, the snapshot holding no copy of them.',
    );
    expect(verificationWords(left)).toContain('— 2 no slice kept.');
  });

  it('says of a set stopped before its end the records no slice reached, and those it did not count', () => {
    expect(
      verificationWords({
        ...clean,
        verdict: 'incomplete',
        slices: {
          read: 1,
          restored: 0,
          notTaken: 0,
          notReached: [{ objectApiName: 'Contact', records: 1500 }],
          lateNotCounted: ['Lead'],
        },
      }),
    ).toBe(
      'Verified against the set of slices set-1: no value found left, but 1 of 1 record were ' +
        'read again — 1500 Contact record(s) no slice reached, Lead records created during the ' +
        'run not counted.',
    );
  });

  it('says of a snapshot that its run did not say every record it left', () => {
    expect(
      verificationWords({
        ...clean,
        verdict: 'incomplete',
        leftUnsaid: true,
        from: 'snapshot',
        backupId: 'run-1-snapshot',
      }),
    ).toBe(
      'Verified against the snapshot run-1-snapshot: no value found left, but 1 of 1 record were ' +
        'read again — the run did not say, with its snapshot, every record it left as it was.',
    );
  });
});
