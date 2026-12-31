import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ForgeExecutionError } from '@sandforge/shared';
import '../../i18n';
import { ForgeGoneFromSource } from './ForgeGoneFromSource';

const report = (
  objectApiName: string,
  goneFromSource?: ForgeExecutionError['goneFromSource'],
): ForgeExecutionError => ({
  objectApiName,
  stage: 'scope',
  failedCount: 0,
  attemptedCount: 0,
  samples: [{ recordSummary: '(gone)', messages: ['in English'] }],
  ...(goneFromSource ? { goneFromSource } : {}),
});

const ACCOUNT = '001000000000001AAA';
const DEALS = ['006000000000001AAA', '006000000000002AAA'];

describe('<ForgeGoneFromSource>', () => {
  it('names the record the clone starts from, and per object those it was still to write', () => {
    render(
      <ForgeGoneFromSource
        reports={[
          report('Account', { rows: 0, ids: [], startedFrom: [ACCOUNT] }),
          report('Contact'),
          report('Opportunity', { rows: 1200, ids: DEALS }),
        ]}
      />,
    );

    expect(screen.getByTestId('forge-results-gone-from-source-Account').textContent).toBe(
      `Account the clone starts from ${ACCOUNT}`,
    );
    expect(screen.getByTestId('forge-results-gone-from-source-Opportunity').textContent).toBe(
      `Opportunity 1,200 records not copied: ${DEALS.join(', ')} (+1198)`,
    );
    expect(screen.queryByTestId('forge-results-gone-from-source-Contact')).toBeNull();
    const said = screen.getByRole('status').textContent;
    expect(said).toContain('no longer holds these records');
    expect(said).toContain('None of the totals here counts them');
  });

  it('says both of an object that has records of each kind', () => {
    render(
      <ForgeGoneFromSource
        reports={[report('Account', { rows: 1, ids: [ACCOUNT], startedFrom: [ACCOUNT] })]}
      />,
    );

    expect(screen.getByTestId('forge-results-gone-from-source-Account').textContent).toBe(
      `Account the clone starts from ${ACCOUNT} 1 record not copied: ${ACCOUNT}`,
    );
  });

  it('says how they are copied all the same, by the button the page offers, and nothing of one it does not', () => {
    const reports = [report('Account', { rows: 0, ids: [], startedFrom: [ACCOUNT] })];
    const { rerender } = render(<ForgeGoneFromSource reports={reports} action="Retry failed" />);
    expect(screen.getByTestId('forge-results-gone-from-source-way-out').textContent).toBe(
      'Restore them from the recycle bin of the source org, then choose “Retry failed”: they are ' +
        'read again and copied.',
    );

    rerender(<ForgeGoneFromSource reports={reports} />);
    expect(screen.queryByTestId('forge-results-gone-from-source-way-out')).toBeNull();
  });

  it('says nothing of a run whose source holds every record', () => {
    const { container } = render(<ForgeGoneFromSource reports={[report('Account')]} />);
    expect(container.childElementCount).toBe(0);
  });
});
