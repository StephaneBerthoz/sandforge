import { emailRelationUntied } from '../../core/common/emailRelations.js';
import { describe, expect, it } from 'vitest';
import {
  buildFrozenManifest,
  leftToThePlatformCoverage,
  ManifestError,
  parseManifest,
  serializeManifest,
  validateManifest,
  type FrozenManifest,
} from './manifest.js';
import type { NonReidentificationReport } from './NonReidentificationControl.js';

const NOW = new Date('2026-08-03T11:00:00Z');

const passingControl: NonReidentificationReport = {
  passed: true,
  checks: [
    { name: 'substitution', passed: true, violations: [] },
    { name: 'clear-empty', passed: true, violations: [] },
    { name: 'formats', passed: true, violations: [] },
    { name: 'no-residual-id', passed: true, violations: [] },
  ],
  author: 'qa-bot',
  checkedAt: NOW.toISOString(),
};

function buildValid(): FrozenManifest {
  return buildFrozenManifest({
    version: '1.4.0',
    source: { orgId: '00DXXXXXXXXXXXX', orgAlias: 'recette', decisionDate: '2026-08-01' },
    saltFingerprint: 'abcdef012345',
    rulesVersion: '1.0.0',
    volumetry: {
      budgetMax: 2500,
      measured: { Account: 12, Contact: 20 },
      measuredAt: '2026-08-03T09:00:00.000Z',
    },
    nonReidentification: passingControl,
    author: 'stephane',
    now: () => NOW,
  });
}

describe('buildFrozenManifest', () => {
  it('contains every required field', () => {
    const manifest = buildValid();
    expect(manifest.version).toBe('1.4.0');
    expect(manifest.status).toBe('frozen');
    expect(manifest.frozenAt).toBe(NOW.toISOString());
    expect(manifest.source).toEqual({
      orgId: '00DXXXXXXXXXXXX',
      orgAlias: 'recette',
      decisionDate: '2026-08-01',
    });
    expect(manifest.saltFingerprint).toBe('abcdef012345');
    expect(manifest.rulesVersion).toBe('1.0.0');
    expect(manifest.volumetry.measured).toEqual({ Account: 12, Contact: 20 });
    expect(manifest.controls.nonReidentification.passed).toBe(true);
    // Dry-run load is the load phase's extension point: null at freeze time.
    expect(manifest.controls.dryRunLoad).toBeNull();
    expect(manifest.controls.author).toBe('stephane');
    expect(manifest.controls.date).toBe(NOW.toISOString());
  });

  it('rejects non-semver version, bad fingerprint, missing source', () => {
    expect(() => buildFrozenManifest({ ...baseInput(), version: '1.4' })).toThrow(ManifestError);
    expect(() => buildFrozenManifest({ ...baseInput(), saltFingerprint: 'xyz' })).toThrow(
      /saltFingerprint/,
    );
    expect(() =>
      buildFrozenManifest({
        ...baseInput(),
        source: { orgId: '', decisionDate: '2026-08-01' },
      }),
    ).toThrow(/source/);
  });

  function baseInput() {
    return {
      version: '1.0.0',
      source: { orgId: '00DXXXXXXXXXXXX', decisionDate: '2026-08-01' },
      saltFingerprint: 'abcdef012345',
      rulesVersion: '1.0.0',
      volumetry: { budgetMax: 2500, measured: {}, measuredAt: NOW.toISOString() },
      nonReidentification: passingControl,
      author: 'stephane',
      now: () => NOW,
    };
  }
});

describe('manifest serialization', () => {
  it('serializes to JSON and parses back losslessly', () => {
    const manifest = buildValid();
    const roundTripped = parseManifest(JSON.parse(serializeManifest(manifest)));
    expect(roundTripped).toEqual(manifest);
  });

  it('never contains the salt itself — only its fingerprint', () => {
    const serialized = serializeManifest(buildValid());
    expect(serialized).toContain('abcdef012345');
    expect(serialized).not.toContain('test-salt');
  });

  it('validateManifest rejects non-object payloads', () => {
    expect(() => parseManifest(['nope'])).toThrow(ManifestError);
    const manifest = buildValid();
    manifest.status = 'draft' as unknown as 'frozen';
    expect(() => validateManifest(manifest)).toThrow(/frozen/);
  });
});

describe('what a manifest says was left to the platform', () => {
  const tracked = { field: 'Type', value: 'TrackedChange', noun: 'tracked change' };
  const coverage = {
    objects: 3,
    truncated: false,
    maxNodes: 50,
    unboundedObjects: [],
    filesLeftOut: [],
  };

  it('names each object with how many records were left out, and why in words', () => {
    expect(
      leftToThePlatformCoverage([
        { objectApiName: 'FeedItem', why: { rows: tracked }, count: 2 },
        { objectApiName: 'FeedComment', why: { rows: tracked, through: 'FeedItemId' }, count: 1 },
        { objectApiName: 'EmailMessageRelation', why: emailRelationUntied('dataset'), count: 1 },
      ]),
    ).toEqual([
      {
        objectApiName: 'FeedItem',
        count: 2,
        note: '2 tracked changes left out: the platform writes them itself',
      },
      {
        objectApiName: 'FeedComment',
        count: 1,
        note: '1 left out: FeedItemId names a tracked change, which the platform writes itself',
      },
      {
        objectApiName: 'EmailMessageRelation',
        count: 1,
        note: expect.stringContaining('1 email relation tied to nobody: the dataset does not hold'),
        untied: 'dataset',
      },
    ]);
  });

  it('keeps the list through a round trip, and reads a manifest written before it', () => {
    const leftToThePlatform = [{ objectApiName: 'FeedItem', count: 1, note: 'one' }];
    const manifest = buildFrozenManifest({
      ...buildValid(),
      nonReidentification: passingControl,
      author: 'stephane',
      coverage: { ...coverage, leftToThePlatform },
      now: () => NOW,
    });

    expect(parseManifest(JSON.parse(serializeManifest(manifest))).coverage).toEqual({
      ...coverage,
      leftToThePlatform,
    });
    expect(() => validateManifest({ ...manifest, coverage })).not.toThrow();
    expect(() =>
      validateManifest({
        ...manifest,
        coverage: { ...coverage, leftToThePlatform: 'FeedItem' as never },
      }),
    ).toThrow(ManifestError);
  });

  it('says how many root records of the selection the dataset goes without', () => {
    const rootsNotRead = { missing: 1, of: 12 };
    const manifest = buildFrozenManifest({
      ...buildValid(),
      nonReidentification: passingControl,
      author: 'stephane',
      coverage: { ...coverage, rootsNotRead },
      now: () => NOW,
    });

    expect(parseManifest(JSON.parse(serializeManifest(manifest))).coverage).toEqual({
      ...coverage,
      rootsNotRead,
    });
    expect(() =>
      validateManifest({
        ...manifest,
        coverage: { ...coverage, rootsNotRead: 'one' as never },
      }),
    ).toThrow(ManifestError);
  });

  it('keeps what the exclusions cost through a round trip, and reads a manifest written before it', () => {
    const exclusionCosts = [
      {
        objectApiName: 'OpportunityLineItem',
        excludedObject: 'PricebookEntry',
        count: 3,
        note: 'three',
      },
    ];
    const manifest = buildFrozenManifest({
      ...buildValid(),
      nonReidentification: passingControl,
      author: 'stephane',
      coverage: { ...coverage, exclusionCosts },
      now: () => NOW,
    });

    expect(parseManifest(JSON.parse(serializeManifest(manifest))).coverage).toEqual({
      ...coverage,
      exclusionCosts,
    });
    expect(() => validateManifest({ ...manifest, coverage })).not.toThrow();
    expect(() =>
      validateManifest({
        ...manifest,
        coverage: { ...coverage, exclusionCosts: 'OpportunityLineItem' as never },
      }),
    ).toThrow(ManifestError);
  });

  it('keeps the required fields the rules leave empty, the fields kept or emptied without a rule, the encrypted fields not kept, the names hidden and the archived activities', () => {
    const said = {
      requiredLeftEmpty: ['BusinessHours.Name', 'OperatingHours.Name'],
      keptWithoutARule: ['BusinessHours.TimeZoneSidKey', 'OperatingHours.TimeZone'],
      clearedWithoutARule: [{ field: 'EmailMessage.ValidatedFromAddress', values: 5 }],
      textsCut: [{ field: 'Case.Subject', values: 2 }],
      encryptedNotKept: ['Contact.SSN__c'],
      hiddenNames: ['Contact.FirstName'],
      archivedActivities: [{ objectApiName: 'Task', count: 12, taken: false }],
      rowsOfDrafts: [{ objectApiName: 'OrderItem', parent: 'Order', count: 2 }],
    };
    const manifest = buildFrozenManifest({
      ...buildValid(),
      nonReidentification: passingControl,
      author: 'stephane',
      coverage: { ...coverage, ...said },
      now: () => NOW,
    });

    expect(parseManifest(JSON.parse(serializeManifest(manifest))).coverage).toEqual({
      ...coverage,
      ...said,
    });
    for (const list of Object.keys(said)) {
      expect(() =>
        validateManifest({ ...manifest, coverage: { ...coverage, [list]: 'Account.Name' } }),
      ).toThrow(ManifestError);
    }
  });
});
