import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import {
  ForgeOrphanParentsCopied,
  orphanParentsCopiedReportLines,
} from './ForgeOrphanParentsCopied';

const BROUGHT = [
  { objectApiName: 'Contact', rows: 1 },
  { objectApiName: 'Account', rows: 1200 },
];

describe('<ForgeOrphanParentsCopied>', () => {
  it('names, by object, the records the clone brought along from outside it', () => {
    render(<ForgeOrphanParentsCopied entries={BROUGHT} simulation={false} />);

    expect(screen.getByTestId('forge-results-orphan-parents-copied-Contact').textContent).toBe(
      'Contact 1 record',
    );
    expect(screen.getByTestId('forge-results-orphan-parents-copied-Account').textContent).toBe(
      'Account 1,200 records',
    );
    expect(screen.getByRole('status').textContent).toMatch(/^Brought along as missing parents/);
  });

  it('says of a simulation what it would bring', () => {
    render(<ForgeOrphanParentsCopied entries={BROUGHT} simulation />);
    expect(screen.getByRole('status').textContent).toMatch(
      /^Would be brought along as missing parents/,
    );
  });

  it('says nothing of a run that brought none, or recorded before it was kept', () => {
    const { container, rerender } = render(
      <ForgeOrphanParentsCopied entries={undefined} simulation={false} />,
    );
    expect(container.childElementCount).toBe(0);
    rerender(<ForgeOrphanParentsCopied entries={[]} simulation={false} />);
    expect(container.childElementCount).toBe(0);
    expect(orphanParentsCopiedReportLines(undefined, false)).toEqual([]);
  });

  it('goes in the report the page copies, a row per object', () => {
    expect(orphanParentsCopiedReportLines(BROUGHT, false)).toEqual([
      '',
      '## Brought Along as Missing Parents',
      '',
      '| Object | Records |',
      '|--------|---------|',
      '| Contact | 1 |',
      '| Account | 1200 |',
    ]);
    expect(orphanParentsCopiedReportLines(BROUGHT, true)[1]).toBe(
      '## Would Be Brought Along as Missing Parents',
    );
  });
});
