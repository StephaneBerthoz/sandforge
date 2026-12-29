import { describe, expect, it, vi } from 'vitest';
import { matchRecordTypes } from './autopilotRecordTypes.js';

const type = (id: string, developerName: string, namespace: string | null = null) => ({
  Id: id,
  Name: developerName,
  DeveloperName: developerName,
  NamespacePrefix: namespace,
  SobjectType: 'Case',
});

describe('matchRecordTypes', () => {
  it('matches the record types of the objects asked by name, in one request of each org', async () => {
    const source = vi.fn(async () => [type('012000000000001AAA', 'Support')]);
    const target = vi.fn(async () => [
      type('012000000000002AAA', 'Support'),
      type('012000000000003AAA', 'Other'),
    ]);

    const matched = await matchRecordTypes(['Case'], source, target);

    expect(matched.mappings).toMatchObject([
      { sourceId: '012000000000001AAA', targetId: '012000000000002AAA', developerName: 'Support' },
    ]);
    expect(matched.targetTypes).toHaveLength(2);
    expect(matched.warnings).toEqual([]);
    expect(source).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("SobjectType IN ('Case')"),
    );
    expect(target).toHaveBeenCalledOnce();
  });

  it('says a type the target holds under a package, which matches nothing', async () => {
    const { mappings, warnings } = await matchRecordTypes(
      ['Case'],
      async () => [type('012000000000001AAA', 'Support')],
      async () => [type('012000000000002AAA', 'Support', 'pkg')],
    );

    expect(mappings).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('pkg');
  });
});
