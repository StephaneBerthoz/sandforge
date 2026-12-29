import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../../i18n';
import en from '../../../i18n/locales/en.json';
import { SmallerCallsPart } from './SmallerCallsPart';

describe('SmallerCallsPart', () => {
  it('draws what a limit cost once its code is in, and nothing for a run that met none', async () => {
    const { container, rerender } = render(<SmallerCallsPart entries={[]} />);
    expect(container.innerHTML).toBe('');

    rerender(
      <SmallerCallsPart
        entries={[{ objectApiName: 'Account', write: 'insert', notes: ['Said by the run.'] }]}
      />,
    );
    expect((await screen.findByTestId('control-smaller-calls-insert-Account')).textContent).toBe(
      `Account ${en.runResults.smallerCalls.write.insert} Said by the run.`,
    );
  });
});
