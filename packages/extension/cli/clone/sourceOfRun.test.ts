import { describe, expect, it } from 'vitest';
import { namedAsKept, otherSourceRefusal } from './sourceOfRun.js';

/*
 * The source of a clone taken up, against the one its journal names: the same
 * org under another alias, another org under the same alias.
 */

const ORG = '00D000000000001AAA';
const REFRESHED = '00D000000000003AAA';
const kept = { sourceOrgId: 'SRC', sourceSalesforceOrgId: ORG };
const JOURNAL = '/runs/one.ndjson';

const line = (source: string) => ({
  setup: { source, depth: 'direct' } as unknown,
  sample: { asked: true, setupWith: (sha: string): unknown => ({ source, sha }) },
  config: { sourceOrgId: source, depth: 'direct' },
});

describe('a line as the run taken up would have named it', () => {
  it('names the source as the journal does, in its setup, its sample’s and its config', () => {
    const named = namedAsKept(line('src-bis'), kept, { alias: 'src-bis', organizationId: ORG });

    expect(named.setup).toEqual({ source: 'SRC', depth: 'direct' });
    expect(named.sample.setupWith('abc')).toEqual({ source: 'SRC', sha: 'abc' });
    expect(named.config).toEqual({ sourceOrgId: 'SRC', depth: 'direct' });
  });

  it.each([
    ['the journal does not say which org its source was', { sourceOrgId: 'SRC' }, ORG],
    ['the source could not be read', kept, undefined],
  ])('is left as it is when %s', (_when, journal, organizationId) => {
    const given = line('src-bis');

    expect(namedAsKept(given, journal, { alias: 'src-bis', organizationId })).toBe(given);
  });
});

describe('a source that is not the one the run read', () => {
  it('is refused by the ids of the two orgs, whatever the alias, with the way out', () => {
    const refused = otherSourceRefusal(
      kept,
      { alias: 'SRC', organizationId: REFRESHED },
      '/my runs/one.ndjson',
    );

    expect(refused?.code).toBe('RESUME_CHANGED');
    expect(refused?.message).toContain(
      `SRC is not the org the run to take up read (${ORG}): it is ${REFRESHED}`,
    );
    expect(refused?.message).toMatch(/--remove ['"]\/my runs\/one\.ndjson['"]/);
  });

  it('is not said of another alias of the org, nor of 15 characters of its id', () => {
    expect(
      otherSourceRefusal(kept, { alias: 'src-bis', organizationId: ORG.slice(0, 15) }, JOURNAL),
    ).toBeUndefined();
  });

  it('is not said when the journal or the line does not know the id', () => {
    const line = { alias: 'src-bis', organizationId: REFRESHED };
    expect(otherSourceRefusal({ sourceOrgId: 'SRC' }, line, JOURNAL)).toBeUndefined();
    expect(
      otherSourceRefusal(kept, { ...line, organizationId: undefined }, JOURNAL),
    ).toBeUndefined();
    expect(otherSourceRefusal(kept, undefined, JOURNAL)).toBeUndefined();
  });
});
