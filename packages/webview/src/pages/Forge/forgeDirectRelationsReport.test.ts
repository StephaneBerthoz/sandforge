import { describe, expect, it } from 'vitest';
import { directRelationsReportLines } from './forgeDirectRelationsReport';

describe('directRelationsReportLines', () => {
  it('says what the run gave, what the target refused and what each kept', () => {
    expect(
      directRelationsReportLines({
        records: 6,
        given: 3,
        without: { records: 1, fields: ['Roles'], refusal: 'FIELD_INTEGRITY_EXCEPTION: a | b' },
        kept: { records: 1, fields: ['IsActive'] },
      }),
    ).toEqual([
      '',
      '## Relations of Contacts With Their Own Accounts',
      '',
      '| | Records | Detail |',
      '|--|---------|--------|',
      '| Linked to the one the platform makes | 6 |  |',
      "| Given the source's fields | 3 |  |",
      '| Given without a field the target refused | 1 | Roles: FIELD_INTEGRITY_EXCEPTION: a \\| b |',
      '| Keep their own value | 1 | IsActive |',
    ]);
  });

  it('says nothing of a run that linked none, or whose relations lacked nothing', () => {
    expect(directRelationsReportLines({ records: 4, given: 0 })).toEqual([]);
    expect(directRelationsReportLines(undefined)).toEqual([]);
  });
});
