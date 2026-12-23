import { describe, expect, it } from 'vitest';
import { frozenVerdictShown } from './frozenVerdictShown';

describe('frozenVerdictShown', () => {
  it('says a verdict in its own word and colour when every check was made', () => {
    expect(
      (['passed', 'partial', 'unstable', 'failed'] as const).map((status) =>
        frozenVerdictShown(status, false),
      ),
    ).toEqual([
      { label: 'frozen.verify.status.passed', variant: 'success' },
      { label: 'frozen.verify.status.partial', variant: 'warning' },
      { label: 'frozen.verify.status.unstable', variant: 'warning' },
      { label: 'frozen.verify.status.failed', variant: 'error' },
    ]);
  });

  it('calls passed no verdict a check of which was not made, and keeps what the others found amiss', () => {
    expect(frozenVerdictShown('passed', true)).toEqual({
      label: 'frozen.verify.status.notFullyChecked',
      variant: 'default',
    });
    expect(frozenVerdictShown('failed', true)).toEqual(frozenVerdictShown('failed', false));
  });
});
