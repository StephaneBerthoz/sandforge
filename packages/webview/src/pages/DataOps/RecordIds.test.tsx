import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { RecordIds } from './RecordIds';

afterEach(cleanup);

describe('RecordIds', () => {
  it('names each record it opens, and says when they are the first ones only', () => {
    const onOpen = vi.fn();
    const { container } = render(
      <RecordIds
        ids={['00T000000000001', '00T000000000002']}
        count={5}
        object="Task"
        org="DevSandbox"
        onOpen={onOpen}
      />,
    );

    expect(container.textContent).toContain('First records:');
    const [first] = screen.getAllByTestId('masking-verify-open');
    expect(first).toHaveAccessibleName(/Task 00T000000000001.*DevSandbox/);
    fireEvent.click(first!);
    expect(onOpen).toHaveBeenCalledWith('00T000000000001');
  });

  it('shows nothing where the host gave no Id', () => {
    const { container } = render(
      <RecordIds ids={undefined} count={3} object="Task" org="DevSandbox" onOpen={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
