import { describe, it, expect, vi } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { fakeId } from '../../test/sampleSource';
import {
  DELTA_OVERLAP_MS,
  changedSinceLiteral,
  deletionKeyOf,
  deletionNotes,
  deletionsFrom,
  deltaOutcomeOf,
  orgDateTime,
  orgDeltaReads,
  anonymizedWithOf,
  planObjectRead,
  readDeltaState,
  scopeFingerprint,
  soqlDateTimeOf,
  sourceReadWhere,
  tallyDeletions,
  type ObjectReadPlan,
  type SyncDeltaReads,
  type SyncWatermark,
} from './SyncDelta.js';

const FP_PATTERN = /^[0-9a-f]{64}$/;

function account(overrides: Partial<SyncObjectConfig> = {}): SyncObjectConfig {
  return {
    objectApiName: 'Account',
    operation: 'upsert',
    externalIdField: 'Ext_Id__c',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 0,
    ...overrides,
  };
}

const CONFIG: Pick<SyncConfig, 'sourceOrgId' | 'targetOrgId' | 'direction' | 'conflictStrategy'> = {
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  conflictStrategy: 'source_wins',
};

function watermark(overrides: Partial<SyncWatermark> = {}): SyncWatermark {
  return {
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    objectApiName: 'Account',
    watermark: '2026-10-13T09:00:00.000Z',
    fingerprint: scopeFingerprint(CONFIG, account()),
    recordedAt: '2026-10-13T09:01:00.000Z',
    ...overrides,
  };
}

describe('readDeltaState', () => {
  it('reads nothing stored as no watermark', () => {
    expect(readDeltaState(undefined)).toEqual({ kind: 'none' });
  });

  it('reads stored watermarks that match the schema', () => {
    const state = { version: 1, entries: [watermark()] };
    expect(readDeltaState(state)).toEqual({ kind: 'stored', state });
  });

  it.each([
    ['a watermark that is not a date', { version: 1, entries: [watermark({ watermark: 'soon' })] }],
    [
      'a fingerprint that is not a hash',
      { version: 1, entries: [watermark({ fingerprint: 'x' })] },
    ],
    ['an unknown version', { version: 2, entries: [] }],
    ['a list where an object was expected', [watermark()]],
  ])('reads %s as unreadable, never half used', (_, raw) => {
    expect(readDeltaState(raw)).toMatchObject({ kind: 'unreadable' });
  });
});

describe('scopeFingerprint', () => {
  it('is a hash that does not depend on the order keys were written in', () => {
    const a = scopeFingerprint(CONFIG, account({ where: "Type = 'A'" }));
    const reordered = Object.fromEntries(
      Object.entries(account({ where: "Type = 'A'" })).reverse(),
    ) as unknown as SyncObjectConfig;
    expect(a).toMatch(FP_PATTERN);
    expect(scopeFingerprint(CONFIG, reordered)).toBe(a);
  });

  it.each<[string, Partial<SyncObjectConfig>]>([
    ['the filter', { where: "Type = 'B'" }],
    ['the operation', { operation: 'update' }],
    ['the key', { externalIdField: 'Other_Key__c' }],
    [
      'a mapping',
      { fieldMappings: [{ sourceField: 'Name', targetField: 'Name', type: 'direct' }] },
    ],
    ['a transform', { transformRules: [{ type: 'trim', config: {} }] }],
    [
      'an add-on',
      { addOnFields: [{ fieldApiName: 'Origin__c', value: 'x', overwriteExisting: true }] },
    ],
  ])('changes with %s', (_, change) => {
    expect(scopeFingerprint(CONFIG, account(change))).not.toBe(scopeFingerprint(CONFIG, account()));
  });

  it('changes with the fields an object is matched on', () => {
    const unkeyed = account({ operation: 'update', externalIdField: undefined });
    const keyed = { ...unkeyed, matchKey: ['AccountNumber', 'Site'] };
    expect(scopeFingerprint(CONFIG, keyed)).not.toBe(scopeFingerprint(CONFIG, unkeyed));
    expect(scopeFingerprint(CONFIG, { ...keyed, matchKey: ['AccountNumber'] })).not.toBe(
      scopeFingerprint(CONFIG, keyed),
    );
    // An empty key is none: the watermark of the object as it ran stays good.
    expect(scopeFingerprint(CONFIG, { ...unkeyed, matchKey: [] })).toBe(
      scopeFingerprint(CONFIG, unkeyed),
    );
  });

  it('changes with the conflict strategy of the run', () => {
    expect(scopeFingerprint({ ...CONFIG, conflictStrategy: 'target_wins' }, account())).not.toBe(
      scopeFingerprint(CONFIG, account()),
    );
  });

  it('changes when the files are turned on, so the records a delta read would pass over have theirs copied', () => {
    const files = { maxFileSizeMB: 10, maxRunMB: 100 };
    expect(scopeFingerprint({ ...CONFIG, files }, account())).not.toBe(
      scopeFingerprint(CONFIG, account()),
    );
    // A cap is no change of scope: a file past it is read again by a later run.
    expect(scopeFingerprint({ ...CONFIG, files: { ...files, maxRunMB: 5 } }, account())).toBe(
      scopeFingerprint({ ...CONFIG, files }, account()),
    );
  });

  it('reads a watermark recorded while a mapping cut the write down to the mapped fields as another scope', () => {
    // Fingerprints 1.70.0 recorded. A delta read from that watermark would
    // leave the records it does not read again without the fields the
    // earlier runs dropped: the object is read in full once.
    expect(scopeFingerprint(CONFIG, account())).toBe(
      '50dc00b939b2531d64aafc6a1ebf810774c95d55b0a0d86d782c2f153eb0be38',
    );
    expect(
      scopeFingerprint(
        CONFIG,
        account({
          fieldMappings: [
            { sourceField: 'BillingCity', targetField: 'ShippingCity', type: 'rename' },
          ],
        }),
      ),
    ).not.toBe('f19eab5275503a5f8d2b83afa46a7ff0d614b31f7009d9308477d6791b3c0d38');
  });

  it('reads an empty filter or key box as none, and ignores the read order', () => {
    const base = scopeFingerprint(CONFIG, account({ externalIdField: 'Ext_Id__c' }));
    expect(scopeFingerprint(CONFIG, account({ where: '  ' }))).toBe(base);
    expect(scopeFingerprint(CONFIG, account({ orderBy: 'Name ASC' }))).toBe(base);
  });
});

describe('planObjectRead', () => {
  it('reads from the watermark recorded under the same scope for the same pair of orgs', () => {
    const plan = planObjectRead(CONFIG, account(), {
      kind: 'stored',
      state: { version: 1, entries: [watermark()] },
    });
    expect(plan).toEqual({
      read: 'delta',
      since: '2026-10-13T09:00:00.000Z',
      fingerprint: scopeFingerprint(CONFIG, account()),
    });
  });

  it('reads whole, saying why, in every other case', () => {
    const stored = (entries: SyncWatermark[], resetAt?: string) => ({
      kind: 'stored' as const,
      state: { version: 1 as const, entries, ...(resetAt ? { resetAt } : {}) },
    });
    expect(planObjectRead(CONFIG, account(), null)).toMatchObject({ reason: 'not_saved' });
    expect(planObjectRead(CONFIG, account(), { kind: 'none' })).toMatchObject({
      reason: 'first_run',
    });
    expect(planObjectRead(CONFIG, account(), { kind: 'unreadable', issue: 'x' })).toMatchObject({
      reason: 'unreadable',
    });
    expect(planObjectRead(CONFIG, account(), stored([]))).toMatchObject({ reason: 'first_run' });
    expect(planObjectRead(CONFIG, account(), stored([], '2026-10-13T10:00:00.000Z'))).toMatchObject(
      { reason: 'reset' },
    );
    expect(
      planObjectRead(CONFIG, account({ where: "Type = 'B'" }), stored([watermark()])),
    ).toMatchObject({ read: 'full', reason: 'scope_changed' });
    // Another target: the watermark belongs to the pair it was recorded for.
    expect(
      planObjectRead({ ...CONFIG, targetOrgId: 'other-org' }, account(), stored([watermark()])),
    ).toMatchObject({ read: 'full', reason: 'first_run' });
  });

  // A record edited on another object can make one of this object related.
  it('reads whole, at every run, an object read for its related records', () => {
    const contacts = account({ relatedOnly: true });
    const under = scopeFingerprint(CONFIG, contacts);
    const stored = {
      kind: 'stored' as const,
      state: { version: 1 as const, entries: [{ ...watermark(), fingerprint: under }] },
    };

    expect(under).not.toBe(scopeFingerprint(CONFIG, account()));
    const again = planObjectRead(CONFIG, contacts, stored);
    expect(again).toMatchObject({ read: 'full', reason: 'related_only' });
    // The watermark kept: what the source deleted since is still looked for.
    expect(again).toHaveProperty('had');
    expect(planObjectRead(CONFIG, contacts, { kind: 'none' })).toMatchObject({
      read: 'full',
      reason: 'first_run',
      otherReasons: ['related_only'],
    });
  });

  it('reads whole an object a removal took copies of, since its watermark counted on them', () => {
    const plan = planObjectRead(CONFIG, account(), {
      kind: 'stored',
      state: {
        version: 1,
        entries: [{ ...watermark(), removedAt: '2026-10-14T08:00:00.000Z' }],
      },
    });

    expect(plan).toMatchObject({ read: 'full', reason: 'removed' });
  });

  it('reads whole an object found emptied in the target, until a run records over the mark', () => {
    const emptiedAt = '2026-10-14T08:00:00.000Z';
    const planOf = (over: Partial<SyncWatermark>, where?: string) =>
      planObjectRead(CONFIG, account(where !== undefined ? { where } : {}), {
        kind: 'stored',
        state: { version: 1, entries: [{ ...watermark(), ...over }] },
      });

    const plan = planOf({ emptiedAt });

    expect(plan).toMatchObject({ read: 'full', reason: 'target_emptied' });
    // What the source deleted since is still looked for from the watermark.
    expect(deletionsFrom(plan)).toBe(deletionsFrom(planOf({})));
    expect(planOf({ emptiedAt }, "Type = 'B'")).toMatchObject({
      reason: 'scope_changed',
      otherReasons: ['target_emptied'],
    });
    expect(readDeltaState({ version: 1, entries: [{ ...watermark(), emptiedAt }] })).toMatchObject({
      kind: 'stored',
      state: { entries: [{ emptiedAt }] },
    });
  });

  it('reads whole an object whose target a sandbox refresh replaced, whatever else changed since', () => {
    const refreshed = {
      kind: 'stored' as const,
      state: {
        version: 1 as const,
        entries: [
          {
            ...watermark(),
            removedAt: '2026-10-14T08:00:00.000Z',
            refreshedAt: '2026-10-14T09:00:00.000Z',
          },
        ],
      },
    };

    // Nothing an earlier run wrote is in the new org: neither its scope, its
    // anonymization nor a removal says why every record is read.
    for (const plan of [
      planObjectRead(CONFIG, account(), refreshed),
      planObjectRead(CONFIG, account({ where: "Type = 'B'" }), refreshed),
      planObjectRead(CONFIG, account(), refreshed, 'run+shorttexts'),
    ]) {
      expect(plan).toMatchObject({ read: 'full', reason: 'target_refreshed' });
    }
  });

  it('reads whole an object whose source a sandbox refresh replaced, and looks for no deletion since', () => {
    const sourceRefreshedAt = '2026-10-14T09:00:00.000Z';
    const stored = (entry: SyncWatermark) => ({
      kind: 'stored' as const,
      state: { version: 1 as const, entries: [entry] },
    });

    const plan = planObjectRead(CONFIG, account(), stored({ ...watermark(), sourceRefreshedAt }));
    const both = planObjectRead(
      CONFIG,
      account(),
      stored({ ...watermark(), sourceRefreshedAt, refreshedAt: sourceRefreshedAt }),
    );

    // The watermark is the replaced org's: from it, the new one's recycle bin says nothing.
    expect(plan).toMatchObject({ read: 'full', reason: 'source_refreshed' });
    expect(deletionsFrom(plan)).toBeUndefined();
    expect(both).toMatchObject({ reason: 'target_refreshed', otherReasons: ['source_refreshed'] });
    expect(deletionsFrom(both)).toBeUndefined();
  });

  it('says every reason that holds for the whole read beside the first, and none where one alone does', () => {
    const entry = watermark({ anonymizedWith: 'run+texts' });
    const planOf = (over: Partial<SyncWatermark>, where?: string) =>
      planObjectRead(
        CONFIG,
        account(where !== undefined ? { where } : {}),
        { kind: 'stored', state: { version: 1, entries: [{ ...entry, ...over }] } },
        'run+shorttexts',
      );
    const refreshedAt = '2026-10-14T09:00:00.000Z';

    expect(planOf({ refreshedAt })).toMatchObject({
      reason: 'target_refreshed',
      otherReasons: ['anonymization_rule_changed'],
    });
    expect(planOf({ refreshedAt }, "Type = 'B'")).toMatchObject({
      reason: 'target_refreshed',
      otherReasons: ['scope_changed', 'anonymization_rule_changed'],
    });
    expect(planOf({ removedAt: refreshedAt }, "Type = 'B'")).toMatchObject({
      reason: 'scope_changed',
      otherReasons: ['anonymization_rule_changed', 'removed'],
    });
    expect(planOf({})).toMatchObject({ reason: 'anonymization_rule_changed' });
    expect(planOf({})).not.toHaveProperty('otherReasons');
    // Said of the read as the run answers it.
    expect(deltaOutcomeOf(planOf({ refreshedAt }), 3)).toMatchObject({
      reason: 'target_refreshed',
      otherReasons: ['anonymization_rule_changed'],
    });
    expect(deltaOutcomeOf(planOf({}), 3)).not.toHaveProperty('otherReasons');
  });

  it('keeps at hand the watermark of an object read whole for another reason, to look for deletions from', () => {
    const known = {
      kind: 'stored' as const,
      state: { version: 1 as const, entries: [watermark()] },
    };
    const delta = planObjectRead(CONFIG, account(), known);
    const whole = planObjectRead(CONFIG, account({ where: "Type = 'B'" }), known);

    expect(whole).toMatchObject({ read: 'full', reason: 'scope_changed' });
    // From where the delta read it replaces would have started.
    expect(deletionsFrom(delta)).toBeDefined();
    expect(deletionsFrom(whole)).toBe(deletionsFrom(delta));
    expect(
      deletionsFrom(
        planObjectRead(CONFIG, account(), { kind: 'stored', state: { version: 1, entries: [] } }),
      ),
    ).toBeUndefined();
  });

  it('says why the deletions of a configuration that carries them were not looked for', () => {
    const known = {
      kind: 'stored' as const,
      state: { version: 1 as const, entries: [watermark()] },
    };
    const first = planObjectRead(CONFIG, account(), {
      kind: 'stored',
      state: { version: 1, entries: [] },
    });
    const said = (plan: ObjectReadPlan, propagates: boolean) =>
      deltaOutcomeOf(plan, 1, undefined, undefined, 0, propagates).deletionsNotLooked;

    expect(said(first, true)).toBe('noPoint');
    expect(said(planObjectRead(CONFIG, account(), known), true)).toBe('notReached');
    expect(said(first, false)).toBeUndefined();
  });

  it('carries the newest file stamp the last run looked at, for the lookups to look past', () => {
    const plan = planObjectRead(CONFIG, account(), {
      kind: 'stored',
      state: {
        version: 1,
        entries: [{ ...watermark(), filesSeen: '2026-10-13T09:20:00.000Z' }],
      },
    });

    expect(plan).toMatchObject({ read: 'delta', filesSeen: '2026-10-13T09:20:00.000Z' });
  });

  it("carries the org's time the watermark was read at, for the next read to start from", () => {
    const plan = planObjectRead(CONFIG, account(), {
      kind: 'stored',
      state: { version: 1, entries: [watermark({ readAt: '2026-10-13T12:00:00.000Z' })] },
    });

    expect(plan).toMatchObject({ read: 'delta', readAt: '2026-10-13T12:00:00.000Z' });
  });

  describe('a run that anonymizes', () => {
    const stored = (entry: SyncWatermark) => ({
      kind: 'stored' as const,
      state: { version: 1 as const, entries: [entry] },
    });
    const SALT_A = 'a1b2c3d4e5f6';
    const SALT_B = '0123456789ab';

    it('reads whole once a watermark recorded as read: the records it would pass over keep their personal data', () => {
      expect(planObjectRead(CONFIG, account(), stored(watermark()), SALT_A)).toMatchObject({
        read: 'full',
        reason: 'anonymization_changed',
      });
    });

    it('reads whole once its salt changed, and once it stops anonymizing', () => {
      const recorded = watermark({ anonymizedWith: SALT_A });
      expect(planObjectRead(CONFIG, account(), stored(recorded), SALT_B)).toMatchObject({
        reason: 'anonymization_changed',
      });
      expect(planObjectRead(CONFIG, account(), stored(recorded))).toMatchObject({
        reason: 'anonymization_changed',
      });
    });

    it('reads from the watermark recorded with the same salt, or with a salt of its own both times', () => {
      expect(
        planObjectRead(CONFIG, account(), stored(watermark({ anonymizedWith: SALT_A })), SALT_A),
      ).toMatchObject({ read: 'delta' });
      expect(
        planObjectRead(CONFIG, account(), stored(watermark({ anonymizedWith: 'run' })), 'run'),
      ).toMatchObject({ read: 'delta' });
    });

    it('says a rule of the anonymization changed, not the anonymization, under the same kept salt or a salt drawn for each run both times', () => {
      // The first run after an update read every object whole and said
      // "anonymization turned on or off, or another salt": neither had happened.
      expect(
        planObjectRead(
          CONFIG,
          account(),
          stored(watermark({ anonymizedWith: SALT_A })),
          `${SALT_A}+texts`,
        ),
      ).toMatchObject({
        read: 'full',
        reason: 'anonymization_rule_changed',
      });
      expect(
        planObjectRead(
          CONFIG,
          account(),
          stored(watermark({ anonymizedWith: 'run' })),
          'run+texts',
        ),
      ).toMatchObject({ reason: 'anonymization_rule_changed' });
      // Another salt beside the rule, or a run that stops anonymizing: the anonymization changed.
      expect(
        planObjectRead(
          CONFIG,
          account(),
          stored(watermark({ anonymizedWith: SALT_A })),
          `${SALT_B}+texts`,
        ),
      ).toMatchObject({ reason: 'anonymization_changed' });
      expect(
        planObjectRead(CONFIG, account(), stored(watermark({ anonymizedWith: `${SALT_A}+texts` }))),
      ).toMatchObject({ reason: 'anonymization_changed' });
      expect(
        planObjectRead(
          CONFIG,
          account(),
          stored(watermark({ anonymizedWith: 'run' })),
          `${SALT_A}+texts`,
        ),
      ).toMatchObject({ reason: 'anonymization_changed' });
    });

    it('says a changed scope before a changed anonymization', () => {
      expect(
        planObjectRead(CONFIG, account({ where: "Type = 'B'" }), stored(watermark()), SALT_A),
      ).toMatchObject({ reason: 'scope_changed' });
    });
  });
});

describe('anonymizedWithOf', () => {
  it("names a kept salt by its fingerprint, a run's own as run, and nothing when the run does not anonymize", () => {
    expect(
      anonymizedWithOf({ saltFingerprint: 'a1b2c3d4e5f6', saltSource: 'environment' }),
    ).toMatch(/^a1b2c3d4e5f6\b/);
    expect(anonymizedWithOf({ saltFingerprint: 'a1b2c3d4e5f6', saltSource: 'run' })).toMatch(
      /^run\b/,
    );
    expect(anonymizedWithOf(undefined)).toBeUndefined();
  });

  it('names beside the salt that the run reads its short texts, which a run of 1.88.0 copied as read', () => {
    const kept = anonymizedWithOf({ saltFingerprint: 'a1b2c3d4e5f6', saltSource: 'file' });
    expect(kept).toBe('a1b2c3d4e5f6+firstnames');
    expect(anonymizedWithOf({ saltFingerprint: 'a1b2c3d4e5f6', saltSource: 'run' })).toBe(
      'run+firstnames',
    );
    const stored = (anonymizedWith: string) => ({
      kind: 'stored' as const,
      state: { version: 1 as const, entries: [watermark({ anonymizedWith })] },
    });
    // Recorded under the same salt by a run that copied its short texts as
    // read: read whole once, said as the rule that changed, not the salt.
    expect(planObjectRead(CONFIG, account(), stored('a1b2c3d4e5f6'), kept)).toMatchObject({
      read: 'full',
      reason: 'anonymization_rule_changed',
    });
    expect(planObjectRead(CONFIG, account(), stored(kept!), kept)).toMatchObject({ read: 'delta' });
    expect(
      readDeltaState({ version: 1, entries: [watermark({ anonymizedWith: kept })] }),
    ).toMatchObject({ kind: 'stored' });
  });

  it('reads whole once a watermark whose run copied a quote’s names, an added address or a phone in a subject as read, or kept in a text the name of another of its records', () => {
    // 1.95.0 recognizes more fields and more numbers, and reads each text for
    // the names of the run's other records: a delta read would pass over the
    // records the runs before it wrote, and those would stay. One rule says
    // them all, so that an object is read whole for them once.
    const kept = anonymizedWithOf({ saltFingerprint: 'a1b2c3d4e5f6', saltSource: 'file' });
    const stored = (anonymizedWith: string) => ({
      kind: 'stored' as const,
      state: { version: 1 as const, entries: [watermark({ anonymizedWith })] },
    });
    expect(
      planObjectRead(CONFIG, account(), stored('a1b2c3d4e5f6+shorttexts'), kept),
    ).toMatchObject({ read: 'full', reason: 'anonymization_rule_changed' });
    expect(planObjectRead(CONFIG, account(), stored(kept!), kept)).toMatchObject({ read: 'delta' });
  });

  it('reads whole once a watermark of 1.95.0, whose texts kept the first name alone of whoever a record is about', () => {
    const kept = anonymizedWithOf({ saltFingerprint: 'a1b2c3d4e5f6', saltSource: 'file' });
    const stored = {
      kind: 'stored' as const,
      state: {
        version: 1 as const,
        entries: [watermark({ anonymizedWith: 'a1b2c3d4e5f6+morefields' })],
      },
    };
    expect(planObjectRead(CONFIG, account(), stored, kept)).toMatchObject({
      read: 'full',
      reason: 'anonymization_rule_changed',
    });
  });

  it('reads whole once a watermark of 1.89.0 or 1.90.0, whose short texts kept a card a date follows', () => {
    // The rule of the short texts changed in 1.91.0: a card in mixed groups
    // or beside a date, more placeholders, a first name beside the last name.
    // A delta read would pass over the records those runs wrote, and the card
    // would stay in the target.
    const stored = (anonymizedWith: string) => ({
      kind: 'stored' as const,
      state: { version: 1 as const, entries: [watermark({ anonymizedWith })] },
    });
    const kept = anonymizedWithOf({ saltFingerprint: 'a1b2c3d4e5f6', saltSource: 'file' });
    const own = anonymizedWithOf({ saltFingerprint: 'a1b2c3d4e5f6', saltSource: 'run' });
    expect(planObjectRead(CONFIG, account(), stored('a1b2c3d4e5f6+texts'), kept)).toMatchObject({
      read: 'full',
      reason: 'anonymization_rule_changed',
    });
    expect(planObjectRead(CONFIG, account(), stored('run+texts'), own)).toMatchObject({
      read: 'full',
      reason: 'anonymization_rule_changed',
    });
    // Once read whole, the next run reads its delta.
    expect(planObjectRead(CONFIG, account(), stored(kept!), kept)).toMatchObject({ read: 'delta' });
    expect(
      readDeltaState({ version: 1, entries: [watermark({ anonymizedWith: kept })] }),
    ).toMatchObject({ kind: 'stored' });
  });

  it('reads back as a watermark records it', () => {
    const state = (anonymizedWith: string) => ({
      version: 1,
      entries: [watermark({ anonymizedWith })],
    });
    expect(readDeltaState(state('a1b2c3d4e5f6'))).toMatchObject({ kind: 'stored' });
    expect(readDeltaState(state('run'))).toMatchObject({ kind: 'stored' });
    expect(readDeltaState(state('the salt itself'))).toMatchObject({ kind: 'unreadable' });
  });
});

describe('soqlDateTimeOf', () => {
  it('writes a date the org gave as a SOQL literal of the same second', () => {
    expect(soqlDateTimeOf('2026-10-13T09:20:00.000Z')).toBe('2026-10-13T09:20:00Z');
    expect(soqlDateTimeOf('2026-10-13T09:20:00.900Z')).toBe('2026-10-13T09:20:00Z');
  });

  it('refuses what is not a date', () => {
    expect(() => soqlDateTimeOf('soon')).toThrow(/Not a date/);
  });
});

describe('changedSinceLiteral and sourceReadWhere', () => {
  it('starts five minutes before the watermark, rounded down to the second, as SOQL writes it', () => {
    expect(DELTA_OVERLAP_MS).toBe(300_000);
    expect(changedSinceLiteral('2026-10-13T09:00:00.750Z')).toBe('2026-10-13T08:55:00Z');
  });

  it('refuses a watermark that is not a date', () => {
    expect(() => changedSinceLiteral('yesterday')).toThrow(/Not a watermark/);
  });

  it('starts at the watermark itself when it is older than five minutes before its read: a calm source reads nothing again', () => {
    expect(changedSinceLiteral('2026-10-13T09:00:00.750Z', '2026-10-13T12:00:00.000Z')).toBe(
      '2026-10-13T09:00:00Z',
    );
  });

  it('starts five minutes before the read when the watermark is more recent: what was in flight is read again', () => {
    expect(changedSinceLiteral('2026-10-13T09:00:00.750Z', '2026-10-13T09:01:30.500Z')).toBe(
      '2026-10-13T08:56:30Z',
    );
  });

  it('starts five minutes before the watermark when its read time is not known, or not a date', () => {
    expect(changedSinceLiteral('2026-10-13T09:00:00.750Z', undefined)).toBe('2026-10-13T08:55:00Z');
    expect(changedSinceLiteral('2026-10-13T09:00:00.750Z', 'noon')).toBe('2026-10-13T08:55:00Z');
  });

  it('adds the bound before the filter and keeps the filter whole in parentheses', () => {
    expect(sourceReadWhere("Type = 'A' OR Type = 'B'", '2026-10-13T08:55:00Z')).toBe(
      "SystemModstamp > 2026-10-13T08:55:00Z AND (Type = 'A' OR Type = 'B')",
    );
    expect(sourceReadWhere(undefined, '2026-10-13T08:55:00Z')).toBe(
      'SystemModstamp > 2026-10-13T08:55:00Z',
    );
  });

  it('leaves a full read to its own filter', () => {
    expect(sourceReadWhere("Type = 'A'", undefined)).toBe("Type = 'A'");
    expect(sourceReadWhere('', undefined)).toBeUndefined();
  });

  it('refuses a filter that does more than filter, and a bound that is not a datetime', () => {
    expect(() => sourceReadWhere('Id != null LIMIT 1', '2026-10-13T08:55:00Z')).toThrow(
      /Invalid SOQL WHERE/,
    );
    expect(() => sourceReadWhere(undefined, '2026-10-13 08:55')).toThrow(/Not a SOQL datetime/);
    expect(() => sourceReadWhere(undefined, '2026-10-13T08:55:00Z OR Id != null')).toThrow(
      /Not a SOQL datetime/,
    );
  });
});

describe('orgDateTime', () => {
  it('reads the datetime the org writes as an ISO string', () => {
    expect(orgDateTime('2026-10-13T09:41:07.000+0000')).toBe('2026-10-13T09:41:07.000Z');
    expect(orgDateTime('2026-10-13T11:41:07.000+0200')).toBe('2026-10-13T09:41:07.000Z');
  });

  it('answers null for anything that is not one', () => {
    expect(orgDateTime(null)).toBeNull();
    expect(orgDateTime('')).toBeNull();
    expect(orgDateTime('later')).toBeNull();
  });
});

describe('orgDeltaReads', () => {
  /** A connection double recording each query with whether it read the recycle bin. */
  function connection(answer: (soql: string, scanAll: boolean) => Record<string, unknown>[]) {
    const asked: Array<{ soql: string; scanAll: boolean }> = [];
    return {
      asked,
      conn: {
        query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) => {
          const scanAll = options?.scanAll === true;
          asked.push({ soql, scanAll });
          return { done: true, records: answer(soql, scanAll) };
        }),
        queryMore: vi.fn(),
      },
    };
  }

  it("takes the watermark from the org's latest SystemModstamp of the object", async () => {
    const source = connection(() => [{ SystemModstamp: '2026-10-13T09:41:07.000+0000' }]);
    const reads = orgDeltaReads(source.conn, connection(() => []).conn);

    await expect(reads.latestModstamp('Account')).resolves.toBe('2026-10-13T09:41:07.000Z');
    expect(source.asked).toEqual([
      {
        soql: 'SELECT SystemModstamp FROM Account ORDER BY SystemModstamp DESC LIMIT 1',
        scanAll: false,
      },
    ]);
  });

  it('counts the records of the source under a condition, and says when it answers no count', async () => {
    const asked: string[] = [];
    const source = {
      query: async (soql: string) => {
        asked.push(soql);
        return { done: true, records: [], ...(asked.length === 1 ? { totalSize: 7 } : {}) };
      },
      queryMore: vi.fn(),
    };
    const reads = orgDeltaReads(source, connection(() => []).conn);

    await expect(reads.countInSource?.('Account', 'Region__c != null')).resolves.toBe(7);
    await expect(reads.countInSource?.('Account', 'Region__c != null')).rejects.toThrow(
      'no count of Account',
    );
    expect(asked[0]).toBe('SELECT COUNT() FROM Account WHERE Region__c != null');
  });

  it('asks the target, never the source, for one record of the object to tell it holds none', async () => {
    const source = connection(() => []);
    const empty = connection(() => []);
    const filled = connection(() => [{ Id: '001T1' }]);

    await expect(orgDeltaReads(source.conn, empty.conn).targetHoldsNone?.('Lead')).resolves.toBe(
      true,
    );
    await expect(orgDeltaReads(source.conn, filled.conn).targetHoldsNone?.('Lead')).resolves.toBe(
      false,
    );
    expect(empty.asked).toEqual([{ soql: 'SELECT Id FROM Lead LIMIT 1', scanAll: false }]);
    expect(source.asked).toEqual([]);
  });

  it("reads the source org's time as an ISO string, and offers none for a source that cannot give it", async () => {
    const source = connection(() => []);
    const reads = orgDeltaReads(
      { ...source.conn, serverTime: async () => '2026-10-13T12:00:00.000+0000' },
      connection(() => []).conn,
    );
    await expect(reads.serverTime?.()).resolves.toBe('2026-10-13T12:00:00.000Z');
    expect(orgDeltaReads(source.conn, connection(() => []).conn).serverTime).toBeUndefined();
    const odd = orgDeltaReads(
      { ...source.conn, serverTime: async () => 'noon' },
      connection(() => []).conn,
    );
    await expect(odd.serverTime?.()).rejects.toThrow(/not a date/);
  });

  it('reads the Organization Id of each org, and leaves out one that does not say', async () => {
    const [from, to] = [fakeId('00D', 1), fakeId('00D', 2)];
    const refusing = {
      query: vi.fn(async () => {
        throw new Error('INVALID_SESSION_ID');
      }),
      queryMore: vi.fn(),
    };

    const both = orgDeltaReads(
      connection(() => [{ Id: from }]).conn,
      connection(() => [{ Id: to }]).conn,
    );
    const one = orgDeltaReads(refusing, connection(() => [{ Id: 'none' }]).conn);

    await expect(both.organizationIds?.()).resolves.toEqual({ source: from, target: to });
    await expect(one.organizationIds?.()).resolves.toEqual({});
  });

  it('answers no watermark for an object without records, and refuses a stamp that is no date', async () => {
    const empty = orgDeltaReads(connection(() => []).conn, connection(() => []).conn);
    await expect(empty.latestModstamp('Account')).resolves.toBeNull();
    const odd = orgDeltaReads(
      connection(() => [{ SystemModstamp: 'never' }]).conn,
      connection(() => []).conn,
    );
    await expect(odd.latestModstamp('Account')).rejects.toThrow(/not a date/);
  });

  it("reads the deleted rows from the source's recycle bin, within the bound and the filter", async () => {
    const source = connection(() => [{ Id: '001D', Ext_Id__c: 'K-1' }]);
    const reads = orgDeltaReads(source.conn, connection(() => []).conn);

    const answer = await reads.deletedRows(
      'Account',
      ['Ext_Id__c'],
      "SystemModstamp > 2026-10-13T08:55:00Z AND (Type = 'A')",
    );
    expect(answer).toEqual({ records: [{ Id: '001D', Ext_Id__c: 'K-1' }], truncated: false });
    expect(source.asked).toEqual([
      {
        soql:
          'SELECT Id, SystemModstamp, Ext_Id__c FROM Account WHERE IsDeleted = true AND ' +
          "(SystemModstamp > 2026-10-13T08:55:00Z AND (Type = 'A'))",
        scanAll: true,
      },
    ]);
  });

  it('asks the source which keys a live record still holds, and the target which ids hold each key', async () => {
    const source = connection(() => [{ Ext_Id__c: 'K-2' }]);
    const target = connection(() => [
      { Id: '001T1', Ext_Id__c: 'K-1' },
      { Id: '001T2', Ext_Id__c: 'k-3' },
      { Id: '001T3', Ext_Id__c: 'K-3' },
    ]);
    const reads = orgDeltaReads(source.conn, target.conn);

    expect([...(await reads.heldInSource('Account', 'Ext_Id__c', ['K-1', 'K-2']))]).toEqual([
      'k-2',
    ]);
    expect(source.asked[0]).toEqual({
      soql: "SELECT Ext_Id__c FROM Account WHERE Ext_Id__c IN ('K-1', 'K-2')",
      scanAll: false,
    });
    const ids = await reads.targetIdsByKey('Account', 'Ext_Id__c', ['K-1', 'K-3']);
    expect(Object.fromEntries(ids)).toEqual({ 'k-1': ['001T1'], 'k-3': ['001T2', '001T3'] });
    expect(target.asked[0].soql).toBe(
      "SELECT Id, Ext_Id__c FROM Account WHERE Ext_Id__c IN ('K-1', 'K-3')",
    );
  });

  it('asks both by a number key past 2,147,483,647 written with a point, refused bare', async () => {
    const source = connection(() => []);
    const target = connection(() => []);
    const reads = orgDeltaReads(source.conn, target.conn);

    await reads.heldInSource('Account', 'Legacy__c', [900000000001]);
    await reads.targetIdsByKey('Account', 'Legacy__c', [900000000001]);

    expect(source.asked[0].soql).toMatch(/ IN \(900000000001\.0\)$/);
    expect(target.asked[0].soql).toMatch(/ IN \(900000000001\.0\)$/);
  });

  it('stops between two lookups once the run is cancelled', async () => {
    const stop = new AbortController();
    stop.abort();
    const reads = orgDeltaReads(connection(() => []).conn, connection(() => []).conn, stop.signal);
    await expect(reads.targetIdsByKey('Account', 'Id', ['001A'])).rejects.toThrow(/cancelled/);
  });
});

describe('deletionKeyOf', () => {
  it('ties no deletion of an object matched on fields', () => {
    for (const operation of ['upsert', 'update'] as const) {
      const key = deletionKeyOf(
        account({ operation, externalIdField: undefined, matchKey: ['AccountNumber'] }),
      );
      expect(key).toEqual({
        refused: expect.stringContaining(
          'deletions are not carried for an object matched on fields',
        ) as string,
      });
    }
  });

  it('ties an update by Id, and an upsert by its External ID read from the same-named field', () => {
    expect(deletionKeyOf(account({ operation: 'update', externalIdField: undefined }))).toEqual({
      sourceField: 'Id',
      keyField: 'Id',
    });
    expect(deletionKeyOf(account())).toEqual({ sourceField: 'Ext_Id__c', keyField: 'Ext_Id__c' });
  });

  it('ties an upsert through the mapping that carries a source field onto the key', () => {
    expect(
      deletionKeyOf(
        account({
          fieldMappings: [
            { sourceField: 'Name', targetField: 'Name', type: 'direct' },
            { sourceField: 'Legacy_Key__c', targetField: 'Ext_Id__c', type: 'rename' },
          ],
        }),
      ),
    ).toEqual({ sourceField: 'Legacy_Key__c', keyField: 'Ext_Id__c' });
  });

  it('ties nothing when the key is written by a constant, an add-on, or nothing at all', () => {
    expect(
      deletionKeyOf(
        account({
          fieldMappings: [{ sourceField: 'x', targetField: 'Ext_Id__c', type: 'constant' }],
        }),
      ),
    ).toMatchObject({ refused: expect.stringContaining('no source field is carried') });
    expect(
      deletionKeyOf(
        account({
          addOnFields: [{ fieldApiName: 'Ext_Id__c', value: 'A', overwriteExisting: true }],
        }),
      ),
    ).toMatchObject({ refused: expect.stringContaining('an add-on writes Ext_Id__c') });
    expect(
      deletionKeyOf(
        account({
          fieldMappings: [{ sourceField: 'Ext_Id__c', targetField: 'Old_Key__c', type: 'rename' }],
        }),
      ),
    ).toMatchObject({ refused: expect.stringContaining('no source field') });
    expect(deletionKeyOf(account({ excludedFields: ['ext_id__c'] }))).toMatchObject({
      refused: expect.stringContaining('no source field'),
    });
    expect(deletionKeyOf(account({ operation: 'insert' }))).toMatchObject({
      refused: expect.stringContaining('finds no record by a key'),
    });
  });

  it('ties an upsert by the key as read when its mappings rename other fields', () => {
    // A mapping renames its field, and the key goes as read: refused as
    // carried by nothing, an object with one rename could carry no deletion.
    expect(
      deletionKeyOf(
        account({ fieldMappings: [{ sourceField: 'Name', targetField: 'Name', type: 'direct' }] }),
      ),
    ).toEqual({ sourceField: 'Ext_Id__c', keyField: 'Ext_Id__c' });
  });
});

describe('tallyDeletions', () => {
  /** Reads answering from fixed rows: deleted in the source, live in the source, held by the target. */
  function reads(
    deleted: Record<string, unknown>[],
    live: string[],
    target: Record<string, string[]>,
  ): SyncDeltaReads & { asked: string[] } {
    const asked: string[] = [];
    return {
      asked,
      latestModstamp: vi.fn(),
      deletedRows: vi.fn(async () => ({ records: deleted, truncated: false })),
      heldInSource: vi.fn(
        async (_o: string, _f: string, values: readonly (string | number | boolean)[]) => {
          asked.push(`live ${values.join(',')}`);
          return new Set(live.filter((v) => values.includes(v)).map((v) => v.toLowerCase()));
        },
      ),
      targetIdsByKey: vi.fn(
        async (_o: string, _f: string, keys: readonly (string | number | boolean)[]) => {
          asked.push(`target ${keys.join(',')}`);
          return new Map(
            Object.entries(target).filter(([k]) =>
              keys.map((x) => String(x).toLowerCase()).includes(k),
            ),
          );
        },
      ),
    };
  }
  const key = { sourceField: 'Ext_Id__c', keyField: 'Ext_Id__c' };
  const asWritten = (row: Record<string, unknown>) => row.Ext_Id__c;

  it('deletes only a target record that alone holds the key of a record the source no longer has', async () => {
    const r = reads(
      [
        { Id: '001A', Ext_Id__c: 'K-1' },
        { Id: '001B', Ext_Id__c: 'K-2' },
        { Id: '001C', Ext_Id__c: 'K-3' },
        { Id: '001D', Ext_Id__c: null },
        { Id: '001E', Ext_Id__c: 'K-5' },
      ],
      // Deleted and created again under the same key.
      ['K-2'],
      { 'k-1': ['001T1'], 'k-3': ['001T3', '001T4'] },
    );

    const tally = await tallyDeletions(r, account(), key, 'SystemModstamp > x', asWritten);

    expect(tally).toEqual({
      ids: ['001T1'],
      read: 5,
      stillInSource: 1,
      ambiguous: 1,
      noKey: 1,
      unrelated: 0,
      truncated: false,
    });
    // The target is asked only for the keys no live source record holds.
    expect(r.asked).toEqual(['live K-1,K-2,K-3,K-5', 'target K-1,K-3,K-5']);
  });

  it('ties by the key as the write computes it, and asks the source by the value it holds', async () => {
    const r = reads([{ Id: '001A', Ext_Id__c: 'k-1' }], [], { 'pre-k-1': ['001T1'] });

    const tally = await tallyDeletions(
      r,
      account(),
      key,
      'SystemModstamp > x',
      (row) => `PRE-${String(row.Ext_Id__c)}`,
    );

    expect(tally.ids).toEqual(['001T1']);
    expect(r.asked).toEqual(['live k-1', 'target PRE-k-1']);
  });

  it('never asks whether an Id is live: a deleted Id cannot be', async () => {
    const r = reads([{ Id: '001A' }], [], { '001a': ['001A'] });

    const tally = await tallyDeletions(
      r,
      account({ operation: 'update' }),
      { sourceField: 'Id', keyField: 'Id' },
      'SystemModstamp > x',
      (row) => row.Id,
    );

    expect(tally.ids).toEqual(['001A']);
    expect(r.heldInSource).not.toHaveBeenCalled();
  });

  it('says what it left alone, and that a read cut short is finished by the next run', () => {
    expect(
      deletionNotes(
        {
          ids: [],
          read: 5,
          stillInSource: 1,
          ambiguous: 1,
          noKey: 1,
          unrelated: 1,
          truncated: true,
        },
        'Ext_Id__c',
      ),
    ).toEqual([
      expect.stringContaining('share their Ext_Id__c with a record the source still holds'),
      expect.stringContaining('match more than one target record on Ext_Id__c'),
      expect.stringContaining('carry no Ext_Id__c'),
      expect.stringContaining('related to none of the records this run reads'),
      expect.stringContaining('read by the next run'),
    ]);
  });
});

describe('deltaOutcomeOf', () => {
  it('says a delta read since its watermark, and a full read with its reason', () => {
    const fingerprint = 'f'.repeat(64);
    expect(
      deltaOutcomeOf(
        { read: 'delta', since: '2026-10-13T09:00:00.000Z', fingerprint },
        3,
        { deleted: 1, deleteFailed: 0 },
        '2026-10-13T10:00:00.000Z',
      ),
    ).toEqual({
      read: 'delta',
      since: '2026-10-13T09:00:00.000Z',
      // No time read with the watermark, kept before 1.88.0: five minutes before it.
      readFrom: '2026-10-13T08:55:00Z',
      changed: 3,
      deletionsChecked: true,
      deleted: 1,
      deleteFailed: 0,
      recorded: '2026-10-13T10:00:00.000Z',
    });
    expect(deltaOutcomeOf({ read: 'full', reason: 'scope_changed', fingerprint }, 12)).toEqual({
      read: 'full',
      reason: 'scope_changed',
      changed: 12,
      deletionsChecked: false,
      deleted: 0,
      deleteFailed: 0,
    });
  });

  it('says beside the watermark the point the read started from, the earlier of the two', () => {
    const fingerprint = 'f'.repeat(64);
    // Read at 09:02:30, the watermark at 09:00:00: the read starts five
    // minutes before the read, at 08:57:30. Said as the watermark alone, a
    // record saved at 08:58 read as one changed after the line's time.
    expect(
      deltaOutcomeOf(
        {
          read: 'delta',
          since: '2026-10-13T09:00:00.000Z',
          readAt: '2026-10-13T09:02:30.000Z',
          fingerprint,
        },
        3,
      ),
    ).toMatchObject({
      since: '2026-10-13T09:00:00.000Z',
      readFrom: '2026-10-13T08:57:30Z',
    });
    // A watermark long before its read: the read starts at the watermark.
    expect(
      deltaOutcomeOf(
        {
          read: 'delta',
          since: '2026-10-13T09:00:00.000Z',
          readAt: '2026-10-13T12:00:00.000Z',
          fingerprint,
        },
        0,
      ),
    ).toMatchObject({ readFrom: '2026-10-13T09:00:00Z' });
    // A full read starts from nowhere.
    expect(
      deltaOutcomeOf({ read: 'full', reason: 'first_run', fingerprint }, 5).readFrom,
    ).toBeUndefined();
  });
});
