import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../../i18n';

const fetched = vi.hoisted(() => vi.fn());
vi.mock('./RunRelations', async (importActual) => {
  fetched();
  return importActual();
});

import { RunRelationsPart } from './RunRelationsPart';

describe('<RunRelationsPart>', () => {
  it('fetches nothing for a run that linked none, and what one linked once it has', async () => {
    const { container, rerender } = render(<RunRelationsPart linkedWithout={[]} />);
    expect(container.childElementCount).toBe(0);
    expect(fetched).not.toHaveBeenCalled();

    rerender(<RunRelationsPart directRelations={{ records: 3, given: 2 }} linkedWithout={[]} />);
    expect((await screen.findByTestId('forge-results-direct-relations')).textContent).toContain(
      '3 relations linked',
    );
    expect(fetched).toHaveBeenCalledOnce();
  });
});
