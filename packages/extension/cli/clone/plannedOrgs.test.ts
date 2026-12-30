import { describe, expect, it } from 'vitest';
import { movedSincePlanned, plannedOrgsOf, plannedOrgsValue } from './plannedOrgs.js';

const SOURCE = '00D000000000001AAA';
const TARGET = '00D000000000002AAA';
const OTHER = '00D000000000003AAA';
const PLANNED = { source: SOURCE, target: TARGET };

describe('the orgs a clone was planned between', () => {
  it('are given to its run as they are read back, two Organization Ids and nothing else', () => {
    expect(plannedOrgsOf(plannedOrgsValue(PLANNED))).toEqual(PLANNED);
    for (const value of ['', SOURCE, `${SOURCE},`, 'SRC,TGT', `${SOURCE},${TARGET},${OTHER}`]) {
      expect(plannedOrgsOf(value)).toBeUndefined();
    }
  });

  it('are the ones its line reaches under any alias, an Id of 15 characters or 18', () => {
    const reached = {
      source: { alias: 'src-of-a-colleague', id: SOURCE },
      target: { alias: 'uat', id: TARGET.slice(0, 15) },
    };
    expect(movedSincePlanned(PLANNED, reached)).toBeUndefined();
  });

  it('refuse each org that is another one, by the alias that reaches it', () => {
    const moved = movedSincePlanned(PLANNED, {
      source: { alias: 'SRC', id: SOURCE },
      target: { alias: 'TGT', id: OTHER },
    });
    expect(moved?.code).toBe('ORG_MOVED');
    expect(moved?.message).toContain(
      `TGT answers as org ${OTHER}, and the target planned was org ${TARGET}`,
    );
    expect(moved?.message).not.toContain('SRC');
    const both = movedSincePlanned(PLANNED, {
      source: { alias: 'SRC', id: OTHER },
      target: { alias: 'TGT', id: SOURCE },
    });
    expect(both?.message).toMatch(/^SRC answers as .*; TGT answers as /);
  });
});
