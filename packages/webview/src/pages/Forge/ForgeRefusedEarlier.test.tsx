import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ForgeExecutionError } from '@sandforge/shared';
import '../../i18n';
import { ForgeRefusedEarlier } from './ForgeRefusedEarlier';

const report = (
  objectApiName: string,
  refusedEarlier?: ForgeExecutionError['refusedEarlier'],
): ForgeExecutionError => ({
  objectApiName,
  stage: 'scope',
  failedCount: 0,
  attemptedCount: 0,
  samples: [{ recordSummary: '(of an earlier part)', messages: ['in English'] }],
  ...(refusedEarlier ? { refusedEarlier } : {}),
});

describe('<ForgeRefusedEarlier>', () => {
  it('says, per object, the records an earlier part lost, and what the target answered', () => {
    render(
      <ForgeRefusedEarlier
        reports={[
          report('OrderItem', { rows: 1, codes: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'] }),
          report('Account'),
          report('Contact', { rows: 1200, codes: [] }),
        ]}
      />,
    );

    expect(screen.getByTestId('forge-results-refused-earlier-OrderItem').textContent).toBe(
      'OrderItem 1 record (FIELD_CUSTOM_VALIDATION_EXCEPTION)',
    );
    expect(screen.getByTestId('forge-results-refused-earlier-Contact').textContent).toBe(
      'Contact 1,200 records',
    );
    expect(screen.queryByTestId('forge-results-refused-earlier-Account')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('this part did not send them again');
  });

  it('says what the run did with them, and never that the target org is without them', () => {
    render(<ForgeRefusedEarlier reports={[report('Account', { rows: 1, codes: ['X_Y'] })]} />);

    const said = screen.getByRole('status').textContent;
    expect(said).toContain('this run did not write them');
    expect(said).toContain('none of the totals here counts them');
    expect(said).not.toContain('target org');
  });

  it('says the target org may hold those refused as duplicates already', () => {
    render(
      <ForgeRefusedEarlier
        reports={[
          report('Contact', { rows: 1, codes: ['STRING_TOO_LONG'] }),
          report('Account', { rows: 2, codes: ['STRING_TOO_LONG', 'DUPLICATE_VALUE'] }),
        ]}
      />,
    );

    expect(screen.getByTestId('forge-results-refused-earlier-held').textContent).toBe(
      'The target org may already hold the records refused with DUPLICATE_VALUE.',
    );
  });

  it('says nothing of a run whose earlier parts lost nothing', () => {
    const { container } = render(<ForgeRefusedEarlier reports={[report('Account')]} />);
    expect(container.childElementCount).toBe(0);
  });
});
