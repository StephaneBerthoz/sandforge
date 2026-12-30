import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../../i18n';

const fetched = vi.hoisted(() => vi.fn());
vi.mock('./ObjectsCutShort', async (importActual) => {
  fetched();
  return importActual();
});

import { ObjectsCutShortPart } from './ObjectsCutShortPart';

describe('<ObjectsCutShortPart>', () => {
  it('fetches nothing for a run that wrote each object to its end, and what it says of one cut short once it has', async () => {
    const { container, rerender } = render(<ObjectsCutShortPart objects={[]} org="DEV" />);
    expect(container.childElementCount).toBe(0);
    expect(fetched).not.toHaveBeenCalled();

    rerender(
      <ObjectsCutShortPart objects={[{ objectApiName: 'Contact', reason: 'LIMIT' }]} org="DEV" />,
    );
    expect((await screen.findByTestId('control-objects-cut-short')).textContent).toBe(
      'The copy of Contact was cut short: LIMIT',
    );
    expect(fetched).toHaveBeenCalledOnce();
  });
});
