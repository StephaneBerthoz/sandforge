import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import '../../i18n';

const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { SeedVerifyPart } from './SeedVerifyPart';

describe('SeedVerifyPart', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
  });

  it('loads the verification of the run it is given, and reads nothing until it is asked', async () => {
    render(<SeedVerifyPart runId="run-1" testId="verify-it" />);

    const verify = await screen.findByTestId('verify-it');
    expect(mockPostMessage).not.toHaveBeenCalled();
    fireEvent.click(within(verify).getByTestId('seed-verify-run'));

    const asked = mockPostMessage.mock.calls.map(
      ([envelope]) => (envelope as { payload: { type: string; payload: unknown } }).payload,
    );
    expect(asked).toMatchObject([{ type: 'seed:verify', payload: { runId: 'run-1' } }]);
  });
});
