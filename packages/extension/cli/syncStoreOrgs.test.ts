import { describe, expect, it } from 'vitest';
import type { RunOrgs } from '../src/modules/sync/runOrganization.js';
import { leftAsideLines, leftAsideOf, orgsOfLine } from './syncStoreOrgs.js';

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
  const saidOf = (orgs: RunOrgs, ...kept: Array<[RunOrgs, number]>) =>
    leftAsideLines('nightly', orgs, leftAsideOf(orgs, new Map(kept)));

  it('is nothing once one of them is between its two orgs', () => {
    expect(
      saidOf(
        line,
        [{ ...line, sourceOrgId: 'SRC', targetOrgId: 'TGT' }, 3],
        [{ sourceOrgId: 'old-src', targetOrgId: 'old-tgt' }, 2],
      ),
    ).toEqual([]);
    expect(saidOf(line)).toEqual([]);
  });

  it('is a line for each two aliases that do not say their orgs, with its records and what to run first', () => {
    const kept: Array<[RunOrgs, number]> = [
      [{ sourceOrgId: 'SRC', targetOrgId: 'my tgt' }, 2],
      [{ sourceOrgId: 'src-bis', targetOrgId: 'TGT' }, 1],
    ];

    expect(leftAsideOf(line, new Map(kept))).toEqual([
      { source: 'SRC', target: 'my tgt', records: 2, why: 'orgsNotKept' },
      { source: 'src-bis', target: 'TGT', records: 1, why: 'orgsNotKept' },
    ]);
    const said = saidOf(line, ...kept);
    expect(said).toHaveLength(2);
    expect(said[0]).toMatch(
      /^configuration nightly: 2 record\(s\) .* kept under SRC -> my tgt, .*--source SRC --target ['"]my tgt['"] first/,
    );
    // The aliases this machine may no longer have, given back to the orgs of the line.
    expect(said[0]).toMatch(
      /sf alias set SRC=<username of src-bis> ['"]my tgt['"]=<username of tgt-bis>/,
    );
    expect(said[1]).toMatch(
      /^configuration nightly: 1 record\(s\) .* kept under src-bis -> TGT, .*--source src-bis --target TGT first/,
    );
    // Not the one the line gives already.
    expect(said[1]).toContain('sf alias set TGT=<username of tgt-bis>');
    expect(said[1]).not.toContain('src-bis=');
  });

  it('counts together what is kept under two aliases with an id of one org and without', () => {
    const names = { sourceOrgId: 'SRC', targetOrgId: 'TGT' };

    expect(
      leftAsideOf(
        line,
        new Map<RunOrgs, number>([
          [names, 2],
          [{ ...names, sourceOrganizationId: SOURCE }, 3],
        ]),
      ),
    ).toEqual([{ source: 'SRC', target: 'TGT', records: 5, why: 'orgsNotKept' }]);
  });

  it('says that the target’s alias named another org, one refreshed since', () => {
    const before = { ...line, targetOrganizationId: REFRESHED };

    expect(leftAsideOf(line, new Map([[before, 4]]))).toEqual([
      { source: 'src-bis', target: 'tgt-bis', records: 4, why: 'targetReplaced' },
    ]);
    const said = saidOf(line, [before, 4]);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(
      '4 record(s) of its earlier runs were copied into the org tgt-bis named before',
    );
  });

  it('is nothing of a source refreshed since under its alias, or one it had: its records keep their ids', () => {
    const before = { ...line, sourceOrganizationId: REFRESHED };
    expect(saidOf(line, [before, 4])).toEqual([]);

    const known = { ...line, sourcesBefore: [{ sourceOrgId: 'prod' }] };
    expect(saidOf(known, [{ ...before, sourceOrgId: 'prod' }, 4])).toEqual([]);
  });

  it('says of a source refreshed and named otherwise at once how to have it known by its first alias', () => {
    const before = { ...line, sourceOrgId: 'prod', sourceOrganizationId: REFRESHED };

    expect(leftAsideOf(line, new Map([[before, 4]]))).toEqual([
      { source: 'prod', target: 'tgt-bis', records: 4, why: 'otherSource' },
    ]);
    const [said] = saidOf(line, [before, 4]);
    expect(said).toContain('4 record(s) of its earlier runs were copied into tgt-bis from prod');
    expect(said).toContain('run it once with --source prod --target tgt-bis first');
    expect(said).toContain('sf alias set prod=<username of src-bis>');
  });

  it('is nothing of records copied into another org, under other aliases', () => {
    const others = { sourceOrgId: 'SRC', targetOrgId: 'TGT', targetOrganizationId: REFRESHED };

    expect(saidOf(line, [others, 4], [{ ...others, sourceOrganizationId: REFRESHED }, 1])).toEqual(
      [],
    );
  });
});
