import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import {
  canonicalJson,
  forgeRunFingerprint,
  rootsFingerprintOf,
  sameRunSetup,
  sampleFingerprintOf,
  sampleOptionsApplied,
} from './runFingerprint.js';

function node(objectApiName: string, overrides: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 10,
    fieldCount: 4,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 3,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'rest',
    ...overrides,
  };
}

function graph(nodes: ForgeGraphNode[]): ForgeGraph {
  return {
    nodes,
    edges: [
      {
        sourceObject: 'Account',
        targetObject: 'Contact',
        relationshipName: 'Contacts',
        type: 'lookup',
      },
    ],
    totalRecords: 0,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };
}

const setup = {
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  config: { depth: 'direct', filters: { Account: "Name != 'x'" } },
};

describe('forgeRunFingerprint', () => {
  it('is the same for the same setup, whatever the order of its keys and what discovery counted', () => {
    const a = forgeRunFingerprint(graph([node('Account'), node('Contact')]), setup);
    const b = forgeRunFingerprint(
      graph([node('Contact', { recordCount: 99, status: 'done' }), node('Account')]),
      {
        config: { filters: { Account: "Name != 'x'" }, depth: 'direct' },
        targetOrgId: 'tgt',
        sourceOrgId: 'src',
      },
    );
    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(b).toBe(a);
  });

  it('changes with an object left out, a field anonymized, a filter, or another target', () => {
    const base = forgeRunFingerprint(graph([node('Account'), node('Contact')]), setup);
    expect(
      forgeRunFingerprint(graph([node('Account'), node('Contact', { included: false })]), setup),
    ).not.toBe(base);
    expect(
      forgeRunFingerprint(
        graph([node('Account'), node('Contact', { anonymizeFields: ['Email'] })]),
        setup,
      ),
    ).not.toBe(base);
    expect(
      forgeRunFingerprint(graph([node('Account'), node('Contact')]), {
        ...setup,
        config: { ...setup.config, filters: { Account: "Name = 'x'" } },
      }),
    ).not.toBe(base);
    expect(
      forgeRunFingerprint(graph([node('Account'), node('Contact')]), {
        ...setup,
        targetOrgId: 'other',
      }),
    ).not.toBe(base);
  });

  it('is the same whether discovery counted a table empty and left it out, or found rows in it', () => {
    // The opportunities' table held rows another check put in the source,
    // none under the record cloned, when the dry run counted it; the real
    // run found it empty again.
    const holding = graph([node('Account'), node('Contact'), node('Opportunity')]);
    const empty = graph([
      node('Account'),
      node('Contact'),
      node('Opportunity', { recordCount: 0, included: false, level: 1 }),
    ]);
    expect(forgeRunFingerprint(empty, setup)).toBe(forgeRunFingerprint(holding, setup));
  });

  it('still changes with a table left out by the user, or one the source would not count', () => {
    const base = forgeRunFingerprint(graph([node('Account'), node('Contact')]), setup);
    expect(
      forgeRunFingerprint(
        graph([
          node('Account'),
          node('Contact', { recordCount: 0, included: false, leftOutByUser: true }),
        ]),
        setup,
      ),
    ).not.toBe(base);
    expect(
      forgeRunFingerprint(
        graph([
          node('Account'),
          node('Contact', {
            recordCount: 0,
            included: false,
            status: 'error',
            errors: ['Record count unavailable: INVALID_TYPE'],
          }),
        ]),
        setup,
      ),
    ).not.toBe(base);
  });
});

describe('the fingerprint of a clone from records', () => {
  const g = graph([node('Account'), node('Contact')]);
  const sha = 'a'.repeat(64);

  it('takes its roots by their object and the SHA-256 of their ids, never where their plan is', () => {
    const a = forgeRunFingerprint(g, {
      ...setup,
      roots: { objectApiName: 'Account', sha256: sha, plan: '/tmp/a.json', readAt: '2026-11-14' },
    });
    expect(
      forgeRunFingerprint(g, { ...setup, roots: { sha256: sha, objectApiName: 'Account' } }),
    ).toBe(a);
    expect(
      forgeRunFingerprint(g, {
        ...setup,
        roots: { objectApiName: 'Account', sha256: 'b'.repeat(64) },
      }),
    ).not.toBe(a);
    expect(forgeRunFingerprint(g, setup)).not.toBe(a);
    expect(rootsFingerprintOf('none')).toBe('none');
  });
});

describe('sameRunSetup', () => {
  const empty = graph([
    node('Account'),
    node('Contact', { recordCount: 0, included: false, level: 1 }),
  ]);

  it('takes the fingerprint of the run it is asked of', () => {
    expect(sameRunSetup(forgeRunFingerprint(empty, setup), empty, setup)).toBe(true);
    expect(sameRunSetup(forgeRunFingerprint(empty, setup), empty, { ...setup, x: 1 })).toBe(false);
  });

  it('takes the fingerprint a journal kept before an empty table counted as one the run takes', () => {
    // The fingerprint of 1.52, which took the graph's own `included`.
    const before = createHash('sha256')
      .update(
        JSON.stringify({
          edges: [
            {
              relationshipName: 'Contacts',
              required: false,
              sourceObject: 'Account',
              targetObject: 'Contact',
            },
          ],
          nodes: [
            { anonymizeFields: [], included: true, objectApiName: 'Account' },
            { anonymizeFields: [], included: false, objectApiName: 'Contact' },
          ],
          setup: {
            config: { depth: 'direct', filters: { Account: "Name != 'x'" } },
            sourceOrgId: 'src',
            targetOrgId: 'tgt',
          },
        }),
      )
      .digest('hex');
    expect(before).not.toBe(forgeRunFingerprint(empty, setup));
    expect(sameRunSetup(before, empty, setup)).toBe(true);
    // Of that kind, a table that holds rows now is a table left in: not alike.
    const holding = graph([node('Account'), node('Contact')]);
    expect(sameRunSetup(before, holding, setup)).toBe(false);
  });

  describe('on a machine whose language orders names otherwise', () => {
    const taken = graph([node('Account'), node('Chat__c'), node('Contact'), node('Czar__c')]);
    /** The fingerprint of an earlier version, its names in the order of `language`. */
    const inTheOrderOf = (language: string): string =>
      createHash('sha256')
        .update(
          canonicalJson({
            nodes: taken.nodes
              .map(({ objectApiName }) => ({ objectApiName, included: true, anonymizeFields: [] }))
              .sort((a, b) => a.objectApiName.localeCompare(b.objectApiName, language)),
            edges: taken.edges.map(({ sourceObject, targetObject, relationshipName }) => ({
              sourceObject,
              targetObject,
              relationshipName,
              required: false,
            })),
            setup,
          }),
        )
        .digest('hex');

    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** This machine, its language `language`. */
    function speaking(language: string): void {
      const { Collator } = Intl;
      vi.spyOn(Intl, 'Collator').mockImplementation(function (locales, options) {
        return new Collator(locales ?? language, options);
      } as typeof Intl.Collator);
    }

    it('gives the fingerprint every other machine gives', () => {
      const here = forgeRunFingerprint(taken, setup);
      expect(inTheOrderOf('cs')).not.toBe(here);
      expect(inTheOrderOf('en')).toBe(here);
      speaking('cs');
      expect(forgeRunFingerprint(taken, setup)).toBe(here);
    });

    it('takes the one an earlier version kept there', () => {
      expect(sameRunSetup(inTheOrderOf('cs'), taken, setup)).toBe(false);
      speaking('cs');
      expect(sameRunSetup(inTheOrderOf('cs'), taken, setup)).toBe(true);
      expect(sameRunSetup(inTheOrderOf('cs'), taken, { ...setup, x: 1 })).toBe(false);
    });
  });

  it('takes the fingerprint a journal kept before discovery told the lookups of the objects it reaches last', () => {
    const relation = {
      sourceObject: 'Account',
      targetObject: 'AccountContactRelation',
      relationshipName: 'AccountContactRelations',
      type: 'lookup' as const,
    };
    const walked = graph([
      node('Account'),
      node('Contact', { level: 1 }),
      node('AccountContactRelation', { level: 1 }),
    ]);
    const before = { ...walked, edges: [...walked.edges, relation] };
    const now = {
      ...walked,
      edges: [
        ...walked.edges,
        { ...relation, required: true },
        { ...relation, sourceObject: 'Contact', required: true, followed: false },
      ],
    };
    const kept = forgeRunFingerprint(before, setup);
    expect(kept).not.toBe(forgeRunFingerprint(now, setup));
    expect(sameRunSetup(kept, now, setup)).toBe(true);
    // The object whose rows it is of is walked: what it says is of the setup.
    const deeper = {
      ...now,
      nodes: [...now.nodes, node('Case', { level: 2 })],
    };
    const keptDeeper = forgeRunFingerprint({ ...before, nodes: deeper.nodes }, setup);
    expect(sameRunSetup(keptDeeper, deeper, setup)).toBe(false);
  });
});

describe('the fingerprint of a sample of the whole org', () => {
  const whole = graph([node('Account'), node('Contact')]);
  /** The panel's setup: the run's config, a sample in it. */
  const panel = (sample: unknown) => ({ ...setup, config: { ...setup.config, sample } });

  it('is the same for options left at their default or given at it, and objects asked whole in any order', () => {
    expect(
      forgeRunFingerprint(whole, panel({ withinMB: 3, whole: ['Region__c', 'Country__c'] })),
    ).toBe(
      forgeRunFingerprint(
        whole,
        panel({
          withinMB: 3,
          seed: 1,
          draw: 'uniform',
          parents: 'all',
          children: 100,
          floor: 1,
          whole: ['Country__c', 'Region__c', 'Country__c'],
        }),
      ),
    );
  });

  it('changes with the seed, the draw, the bounds, the parents, the children, the floor and the objects asked whole', () => {
    const base = forgeRunFingerprint(whole, panel({ withinMB: 3 }));
    for (const other of [
      { withinMB: 3, seed: 2 },
      { withinMB: 3, draw: 'recent' },
      { withinMB: 4 },
      { withinMB: 3, maxTotal: 500 },
      { withinMB: 3, parents: 'required' },
      { withinMB: 3, children: 'all' },
      { withinMB: 3, floor: 0 },
      { withinMB: 3, whole: ['Region__c'] },
    ]) {
      expect(forgeRunFingerprint(whole, panel(other))).not.toBe(base);
    }
  });

  // A plan replayed is the same plan wherever its folder is: the run is
  // fingerprinted by its ids, never by where they were read from.
  it('changes with the plan a run replays, by its SHA-256, never with its path', () => {
    const at = (plan: string, planSha256: string) =>
      forgeRunFingerprint(whole, panel({ withinMB: 3, plan, planSha256 }));

    expect(at('/home/a/forge-samples/x', 'a'.repeat(64))).toBe(
      at('/tmp/copied/plan', 'a'.repeat(64)),
    );
    expect(at('/home/a/forge-samples/x', 'a'.repeat(64))).not.toBe(
      at('/home/a/forge-samples/x', 'b'.repeat(64)),
    );
    expect(
      forgeRunFingerprint(whole, panel({ withinMB: 3, plan: '/home/a/forge-samples/x' })),
    ).toBe(forgeRunFingerprint(whole, panel({ withinMB: 3 })));
  });

  it('reads a sample at the top of the setup, as the command line gives it, as the panel’s', () => {
    expect(
      forgeRunFingerprint(whole, { ...setup, sample: { seed: 1, plan: '/a', planSha256: 'c' } }),
    ).toBe(
      forgeRunFingerprint(whole, { ...setup, sample: sampleFingerprintOf({ plan: '/b' }, 'c') }),
    );
    expect(sampleFingerprintOf(undefined)).toBeUndefined();
  });

  it('keeps the fingerprint of a run of every record as it was', () => {
    expect(forgeRunFingerprint(whole, panel(undefined))).toBe(forgeRunFingerprint(whole, setup));
    expect(sameRunSetup(forgeRunFingerprint(whole, setup), whole, panel(undefined))).toBe(true);
  });

  /*
   * Two setups that differ by the roots alone drew different samples under
   * one fingerprint: a Simulate's plan drawn for one window was taken up by
   * the run asked another.
   */
  it('changes with the window, the filters on the roots and the strata, and keeps the last days as days', () => {
    const base = forgeRunFingerprint(whole, panel({ withinMB: 3 }));
    const window = { field: 'CreatedDate', from: '2025-01-01T00:00:00Z' };
    const fingerprints = [
      { withinMB: 3, window },
      { withinMB: 3, window: { ...window, from: '2025-02-01T00:00:00Z' } },
      { withinMB: 3, window: { ...window, field: 'LastModifiedDate' } },
      { withinMB: 3, window: { field: 'CreatedDate', lastDays: 30 } },
      { withinMB: 3, window: { field: 'CreatedDate', lastDays: 90 } },
      { withinMB: 3, rootWhere: { Account: "BillingCountry = 'France'" } },
      { withinMB: 3, rootWhere: { Account: "BillingCountry = 'Spain'" } },
      { withinMB: 3, strata: ['Account.RecordTypeId'] },
      { withinMB: 3, strata: ['RecordTypeId'] },
    ].map((sample) => forgeRunFingerprint(whole, panel(sample)));

    expect(new Set([base, ...fingerprints]).size).toBe(fingerprints.length + 1);
    expect(sampleFingerprintOf({ window: { field: 'CreatedDate', lastDays: 30 } })?.window).toEqual(
      { field: 'CreatedDate', lastDays: 30 },
    );
  });

  it('is the same for the same roots said in another order, the filters’ text trimmed', () => {
    expect(
      forgeRunFingerprint(
        whole,
        panel({
          rootWhere: { Lead: "Status = 'New'", Account: "Type = 'Customer'" },
          strata: ['Lead.Status', 'Account.RecordTypeId'],
        }),
      ),
    ).toBe(
      forgeRunFingerprint(
        whole,
        panel({
          strata: ['Account.RecordTypeId', 'Lead.Status', 'Account.RecordTypeId'],
          rootWhere: { Account: "  Type = 'Customer' ", Lead: "Status = 'New'" },
        }),
      ),
    );
  });

  it('takes a sample of every root as it took it before its roots could be chosen', () => {
    expect(sampleOptionsApplied({ withinMB: 3, rootWhere: {}, strata: [] })).toEqual({
      withinMB: 3,
      seed: 1,
      draw: 'uniform',
      parents: 'all',
      children: 100,
      floor: 1,
      whole: [],
    });
  });
});
