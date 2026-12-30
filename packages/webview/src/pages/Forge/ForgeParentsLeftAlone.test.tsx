import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { ForgeParentsLeftAlone, parentsLeftAloneReportLines } from './ForgeParentsLeftAlone';

const FIRST = '003000000000001AAA';
const SECOND = '003000000000002AAA';
const ALONE = [
  { objectApiName: 'Contact', rows: 1, ids: [FIRST] },
  { objectApiName: 'Account', rows: 23, ids: ['001000000000001AAA', '001000000000002AAA'] },
];

describe('<ForgeParentsLeftAlone>', () => {
  it('names each parent that stands alone, and the button that deletes them', () => {
    render(<ForgeParentsLeftAlone entries={ALONE} simulation={false} />);

    expect(screen.getByTestId('forge-results-parents-left-alone-Contact').textContent).toBe(
      `Contact 1 record: ${FIRST}`,
    );
    expect(screen.getByTestId('forge-results-parents-left-alone-Account').textContent).toBe(
      'Account 23 records: 001000000000001AAA, 001000000000002AAA, and 21 more',
    );
    expect(screen.getByRole('status').textContent).toContain(
      '“Delete the records this run created” deletes them',
    );
  });

  it('names no button on a simulation, which left nothing to delete', () => {
    render(<ForgeParentsLeftAlone entries={ALONE} simulation />);

    const said = screen.getByRole('status').textContent;
    expect(said).toMatch(/^Would be left alone in the target/);
    expect(said).not.toContain('deletes them');
  });

  it('says nothing of a run that left none, or recorded before it was kept', () => {
    const { container, rerender } = render(
      <ForgeParentsLeftAlone entries={undefined} simulation={false} />,
    );
    expect(container.childElementCount).toBe(0);
    rerender(<ForgeParentsLeftAlone entries={[]} simulation={false} />);
    expect(container.childElementCount).toBe(0);
    expect(parentsLeftAloneReportLines(undefined, false)).toEqual([]);
  });

  it('goes in the report the page copies, a row per object', () => {
    const contacts = [{ objectApiName: 'Contact', rows: 3, ids: [FIRST, SECOND] }];

    expect(parentsLeftAloneReportLines(contacts, false)).toEqual([
      '',
      '## Parents Left Alone in the Target',
      '',
      '| Object | Records | Ids |',
      '|--------|---------|-----|',
      `| Contact | 3 | ${FIRST}, ${SECOND}, and 1 more |`,
    ]);
    expect(parentsLeftAloneReportLines(contacts, true)[1]).toBe(
      '## Parents That Would Be Left Alone in the Target',
    );
  });
});
