import { describe, it, expect } from 'vitest';
import { writtenByThePlatform } from './writtenByThePlatform.js';

describe('writtenByThePlatform', () => {
  it('counts the rows of the objects written with the same record together', () => {
    const { rows, parts } = writtenByThePlatform([
      { objectApiName: 'OpportunityTeamMember', rows: 1 },
      { objectApiName: 'AccountContactRelation', rows: 2 },
      { objectApiName: 'OpportunitySplit', rows: 3 },
    ]);
    expect(rows).toBe(6);
    expect(parts).toContain('2 written by the platform with their contact');
    expect(parts).toHaveLength(2);
  });

  it('says of what is not written yet that it would be', () => {
    expect(
      writtenByThePlatform([{ objectApiName: 'AccountContactRelation', rows: 2 }], false).parts,
    ).toEqual(['2 would be written by the platform with their contact']);
  });

  it('says nothing of a run that left the platform none', () => {
    expect(writtenByThePlatform(undefined)).toEqual({ rows: 0, parts: [] });
  });
});
