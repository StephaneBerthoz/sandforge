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

  it('says nothing of a run whose earlier parts lost nothing', () => {
    const { container } = render(<ForgeRefusedEarlier reports={[report('Account')]} />);
    expect(container.childElementCount).toBe(0);
  });
});
