import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../../i18n';
import { WithoutFieldsPart } from './WithoutFieldsPart';

describe('WithoutFieldsPart', () => {
  it('draws the records written without a field once its code is in, and nothing when none was', async () => {
    const { container, rerender } = render(<WithoutFieldsPart written={undefined} />);
    expect(container.innerHTML).toBe('');

    rerender(
      <WithoutFieldsPart
        written={{
          rows: 1,
          fields: [
            { field: 'Email', rows: 1, refusedBy: 'invalid-email', reason: 'Said by the org.' },
          ],
        }}
      />,
    );

    const line = await screen.findByTestId('node-written-without-fields');
    expect(line.textContent).toBe(
      '1 record written again without the fields the target org refused it on:' +
        'Email, left out of 1 record: the target org does not take its value as an email ' +
        "address. The target's words: Said by the org.",
    );
  });
});
