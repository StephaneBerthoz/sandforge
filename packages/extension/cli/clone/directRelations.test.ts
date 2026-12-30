import { describe, expect, it } from 'vitest';
import type { ForgeDirectRelations } from '@sandforge/shared';
import { directRelationsKept, directRelationsText } from './directRelations.js';

const FILLED: ForgeDirectRelations = {
  records: 6,
  given: 2,
  without: { records: 1, fields: ['Roles'], refusal: 'FIELD_INTEGRITY_EXCEPTION: Roles' },
  kept: { records: 1, fields: ['IsActive'] },
  filled: { records: 1, relations: [{ id: '07kT00000000001AAA', fields: ['Roles'] }] },
};

describe('what a clone prints of the relations it linked to those the platform makes', () => {
  it('says how many it gave their fields, what the target refused and what each kept', () => {
    expect(directRelationsText({ directRelations: FILLED })).toEqual([
      '',
      'AccountContactRelation:',
      '  6 record(s) linked to the relation the platform makes of their contact with its account, ' +
        "not written; 2 given the source's fields they lacked.",
      '  1 of them given without Roles, which the target refused (FIELD_INTEGRITY_EXCEPTION: Roles).',
      '  1 of them keeps its own value of IsActive, which the source holds another of: only what it ' +
        'held empty is given to a relation the run did not just make, or that someone has ' +
        'written to since.',
    ]);
  });

  it('says of a dry run what an update would give them', () => {
    expect(
      directRelationsText({
        directRelations: { records: 4, given: 0, wouldGive: { records: 1, fields: ['Roles'] } },
      }),
    ).toEqual([
      '',
      'AccountContactRelation:',
      '  4 record(s) would be linked to the relation the platform makes of their contact with its ' +
        "account, not inserted; 1 would be given the source's fields it lacks (Roles).",
    ]);
  });

  it('says nothing where no relation lacked anything', () => {
    expect(directRelationsText({})).toEqual([]);
    expect(directRelationsText({ directRelations: { records: 4, given: 0 } })).toEqual([]);
  });

  it('keeps the ids of those it filled in the summary, but for a run whose ids are in its journal', () => {
    expect(directRelationsKept({ directRelations: FILLED })).toEqual({ directRelations: FILLED });
    expect(directRelationsKept({ directRelations: FILLED, remapInJournal: true })).toEqual({
      directRelations: { ...FILLED, filled: { records: 1, relations: [] } },
    });
    expect(directRelationsKept({})).toEqual({});
  });
});
