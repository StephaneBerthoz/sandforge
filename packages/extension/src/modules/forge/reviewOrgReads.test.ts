import { describe, expect, it } from 'vitest';

import { READ_AS_SOQL } from '../../core/metadata/readAs.js';
import { ForgeMetadataDiff } from './ForgeMetadataDiff.js';
import { compareForReview, reviewOrgReads, type ReviewReadConnection } from './reviewOrgReads.js';

/** An org's connection that answers `viewAllData` and keeps what each API is sent. */
function connectionOf(viewAllData: boolean | 'refused') {
  const queried: string[] = [];
  const tooled: string[] = [];
  const conn: ReviewReadConnection = {
    query: async (soql) => {
      queried.push(soql);
      if (viewAllData === 'refused') {
        throw Object.assign(new Error("sObject type 'UserPermissionAccess' is not supported."), {
          errorCode: 'INVALID_TYPE',
        });
      }
      return { records: [{ PermissionsViewAllData: viewAllData }] };
    },
    tooling: {
      query: async (soql) => {
        tooled.push(soql);
        return { done: true, records: [{ QualifiedApiName: 'Region__c' }] };
      },
    },
  };
  return { conn, queried, tooled };
}

describe('what Review reads of the two orgs beside their describes', () => {
  it('reads how the source is read in one query of the source alone', async () => {
    const source = connectionOf(false);
    const target = connectionOf(true);
    const reads = reviewOrgReads(async (orgId) => (orgId === 'src' ? source.conn : target.conn));

    expect(await reads.readAsOf('src')).toEqual({ viewAllData: false });
    expect(source.queried).toEqual([READ_AS_SOQL]);
    expect(target.queried).toEqual([]);
  });

  it('says permissions not read, and never throws, when the org refuses the read or cannot be reached', async () => {
    const refused = reviewOrgReads(async () => connectionOf('refused').conn);
    expect(await refused.readAsOf('src')).toEqual({
      unread: "INVALID_TYPE: sObject type 'UserPermissionAccess' is not supported.",
    });

    const unreached = reviewOrgReads(async () => {
      throw new Error('No authorization information found for SRC');
    });
    expect(await unreached.readAsOf('src')).toEqual({
      unread: 'No authorization information found for SRC',
    });
  });

  it('asks FieldDefinition of the org it is given, through its Tooling API, as the org pages it', async () => {
    const source = connectionOf(true);
    const target = connectionOf(true);
    const reads = reviewOrgReads(async (orgId) => (orgId === 'src' ? source.conn : target.conn));

    const page = await reads
      .definitionsOf('tgt')
      .tooling('SELECT QualifiedApiName FROM FieldDefinition');

    expect(page).toEqual({ done: true, records: [{ QualifiedApiName: 'Region__c' }] });
    expect(target.tooled).toEqual(['SELECT QualifiedApiName FROM FieldDefinition']);
    expect(source.tooled).toEqual([]);
  });

  it('compares the two orgs with the target’s FieldDefinition, and says how the source is read beside', async () => {
    // Deployed in the target and hidden from the user the clone writes as,
    // a field was said "Deploy the field"; read without View All Data, the
    // source was counted as if whole.
    const source = connectionOf(false);
    const target = connectionOf(true);
    const field = (name: string) => ({ name, type: 'string', createable: true });
    const diff = new ForgeMetadataDiff({
      describeObject: async (orgId) => ({
        fields: orgId === 'src' ? [field('Name'), field('Region__c')] : [field('Name')],
      }),
    });

    const compared = await compareForReview(
      diff,
      { sourceOrgId: 'src', targetOrgId: 'tgt', objectApiNames: ['Account'] },
      async (orgId) => (orgId === 'src' ? source.conn : target.conn),
    );

    expect(compared.readAs).toEqual({ viewAllData: false });
    expect(compared.diffs.map(({ fieldApiName, issue }) => [fieldApiName, issue])).toEqual([
      ['Region__c', 'hidden'],
    ]);
    expect(target.tooled).toHaveLength(1);
    expect(source.tooled).toEqual([]);
  });
});
