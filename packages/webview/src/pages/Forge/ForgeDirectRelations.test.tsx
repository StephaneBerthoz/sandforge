import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ForgeDirectRelations as DirectRelationsSaid } from '@sandforge/shared';
import '../../i18n';
import { directRelationsReportLines, ForgeDirectRelations } from './ForgeDirectRelations';

const RUN: DirectRelationsSaid = {
  records: 6,
  given: 3,
  without: { records: 1, fields: ['Roles'], refusal: 'FIELD_INTEGRITY_EXCEPTION: a | b' },
  kept: { records: 1, fields: ['IsActive'] },
};

describe('<ForgeDirectRelations>', () => {
  it('says how many were given their fields, what the target refused and what each kept', () => {
    render(<ForgeDirectRelations said={RUN} />);

    const box = screen.getByTestId('forge-results-direct-relations');
    expect(box.textContent).toContain('Relations of contacts with their own accounts');
    expect(box.textContent).toContain(
      "6 relations linked to the ones the platform makes of a contact with its account, not written; given the source's fields they lacked: 3.",
    );
    expect(box.textContent).toContain('without Roles, which the target refused');
    expect(box.textContent).toContain('FIELD_INTEGRITY_EXCEPTION');
    expect(box.textContent).toContain('1 of them keeps its own value of IsActive');
  });

  it('says of a run that leaves what the target held why a relation keeps its value', () => {
    render(<ForgeDirectRelations said={RUN} leavesHeld />);

    const box = screen.getByTestId('forge-results-direct-relations');
    expect(box.textContent).toContain(
      '1 of them keeps its own value of IsActive, which the source holds another of: the target org held the contact before the run.',
    );
    expect(box.textContent).not.toContain('only the fields it holds empty');
  });

  it('says of a simulation what an update would give', () => {
    render(
      <ForgeDirectRelations
        said={{ records: 4, given: 0, wouldGive: { records: 3, fields: ['IsActive', 'Roles'] } }}
      />,
    );

    expect(screen.getByTestId('forge-results-direct-relations').textContent).toContain(
      "4 relations would be linked to the ones the platform makes of a contact with its account, not written. Would be given the source's fields they lack (IsActive, Roles): 3.",
    );
  });

  it('says nothing of a run that linked none, or whose relations lacked nothing', () => {
    const { container, rerender } = render(<ForgeDirectRelations said={undefined} />);
    expect(container.childElementCount).toBe(0);
    rerender(<ForgeDirectRelations said={{ records: 4, given: 0 }} />);
    expect(container.childElementCount).toBe(0);
    expect(directRelationsReportLines({ records: 4, given: 0 })).toEqual([]);
    expect(directRelationsReportLines(undefined)).toEqual([]);
  });

  it('goes in the report the page copies', () => {
    expect(directRelationsReportLines(RUN)).toEqual([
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
});
