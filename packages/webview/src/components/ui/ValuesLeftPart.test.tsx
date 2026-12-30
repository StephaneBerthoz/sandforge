import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { ValuesLeftPart } from './ValuesLeftPart';

describe('ValuesLeftPart', () => {
  it('draws the lines of a result that says some, once they are loaded', async () => {
    render(
      <ValuesLeftPart
        left={[{ objectApiName: 'Contact', historyObject: 'ContactHistory', left: 3 }]}
        testId="left"
      />,
    );
    expect((await screen.findByTestId('left')).textContent).toContain(
      'Contact: 3 lines of field history (ContactHistory)',
    );
  });

  it('draws nothing for a run that left none', () => {
    const { container, rerender } = render(<ValuesLeftPart left={undefined} testId="left" />);
    expect(container.innerHTML).toBe('');
    rerender(<ValuesLeftPart left={[]} testId="left" />);
    expect(container.innerHTML).toBe('');
  });
});
