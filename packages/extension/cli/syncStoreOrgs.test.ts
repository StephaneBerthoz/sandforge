import { describe, expect, it } from 'vitest';
import type { RunOrgs } from '../src/modules/sync/runOrganization.js';
import { leftAsideLines, orgsOfLine } from './syncStoreOrgs.js';

/*
 * The orgs of a line of `sandforge sync --config-file`, against those its
 * store keeps records between.
 */

const SOURCE = '00D000000000001AAA';
const TARGET = '00D000000000002AAA';
const REFRESHED = '00D000000000003AAA';

const line: RunOrgs = {
  sourceOrgId: 'src-bis',
  sourceOrganizationId: SOURCE,
  targetOrgId: 'tgt-bis',
  targetOrganizationId: TARGET,
};

describe('the orgs of a line', () => {
  it('are its aliases with the id of each, the target’s as its own record says it', () => {
    expect(
      orgsOfLine(
        { source: 'src-bis', target: 'tgt-bis' },
        { orgId: SOURCE },
        { orgId: REFRESHED },
        { id: TARGET },
      ),
    ).toEqual(line);
  });

  it('take the target’s session for its id when its record was not read, and no id where none is known', () => {
    const names = { source: 'src-bis', target: 'tgt-bis' };
    expect(orgsOfLine(names, { orgId: SOURCE }, { orgId: TARGET }, undefined)).toEqual(line);
    expect(orgsOfLine(names, {}, {}, undefined)).toEqual({
      sourceOrgId: 'src-bis',
      targetOrgId: 'tgt-bis',
    });
  });
});

describe('what a run says of the records its store keeps between other orgs', () => {
  it('is nothing once one of them is between its two orgs', () => {
    const kept = new Map<RunOrgs, number>([
      [{ ...line, sourceOrgId: 'SRC', targetOrgId: 'TGT' }, 3],
      [{ sourceOrgId: 'old-src', targetOrgId: 'old-tgt' }, 2],
    ]);

    expect(leftAsideLines('nightly', line, kept)).toEqual([]);
    expect(leftAsideLines('nightly', line, new Map())).toEqual([]);
  });

  it('names the aliases of those that do not say their orgs, and the line to run first', () => {
    const said = leftAsideLines(
      'nightly',
      line,
      new Map([
        [{ sourceOrgId: 'SRC', targetOrgId: 'my tgt' }, 2],
        [{ sourceOrgId: 'SRC', targetOrgId: 'TGT' }, 1],
      ]),
    );

    expect(said).toHaveLength(1);
    expect(said[0]).toContain('configuration nightly: 3 record(s)');
    expect(said[0]).toContain('kept under SRC -> my tgt, SRC -> TGT');
    expect(said[0]).toMatch(/--source SRC --target ['"]my tgt['"] first/);
  });

  it('says of the same aliases that they named another org, one refreshed since', () => {
    const before = { ...line, sourceOrganizationId: REFRESHED };

    const said = leftAsideLines('nightly', line, new Map([[before, 4]]));

    expect(said).toHaveLength(1);
    expect(said[0]).toContain(
      '4 record(s) of its earlier runs were copied when src-bis or tgt-bis',
    );
  });

  it('says nothing of those known to be of other orgs under other aliases', () => {
    const others = { ...line, sourceOrgId: 'SRC', sourceOrganizationId: REFRESHED };

    expect(leftAsideLines('nightly', line, new Map([[others, 4]]))).toEqual([]);
  });
});
