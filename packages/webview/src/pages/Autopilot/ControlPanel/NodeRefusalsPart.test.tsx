import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

/** The refusals when their module is evaluated, which happens once a file. */
const evaluated = vi.hoisted(() => new Set<string>());

vi.mock('./NodeRefusals', () => {
  evaluated.add('NodeRefusals');
  return {
    NodeRefusals: ({ refusals }: { refusals: unknown[] }) => (
      <p data-testid="refusals">{refusals.length}</p>
    ),
  };
});

import { NodeRefusalsPart } from './NodeRefusalsPart';

const REFUSED = { statusCode: 'CODE', fields: [], count: 1, message: 'Refused.' };

describe('NodeRefusalsPart', () => {
  it('fetches nothing for a node nothing refused, then draws the refusals once there is one', async () => {
    const { container, rerender } = render(
      <NodeRefusalsPart title="Refused" refusals={undefined} testId="node-refusals" />,
    );
    rerender(<NodeRefusalsPart title="Refused" refusals={[]} testId="node-refusals" />);
    expect(container.innerHTML).toBe('');
    expect(evaluated.has('NodeRefusals')).toBe(false);

    rerender(<NodeRefusalsPart title="Refused" refusals={[REFUSED]} testId="node-refusals" />);
    expect((await screen.findByTestId('refusals')).textContent).toBe('1');
  });
});
