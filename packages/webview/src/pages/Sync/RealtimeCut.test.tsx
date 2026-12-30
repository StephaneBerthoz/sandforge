import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { RealtimeCut } from './RealtimeCut';

/** A moment of this machine's own clock, as the host sends it. */
const at = (day: number, hours: number, minutes: number): string =>
  new Date(2026, 8, day, hours, minutes).toISOString();

describe('RealtimeCut', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 8, 23, 14, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives the day with the hour of a cut that began on another day', () => {
    render(<RealtimeCut cut={{ since: at(22, 22, 10) }} connecting org="DEV-SB" />);

    expect(screen.getByTestId('realtime-cut').textContent).toMatch(
      /no answer since Sep 22, 2026, 10:10\sPM\./u,
    );
  });

  it('gives the day a cut that lasted overnight began, and the day of one over since yesterday', () => {
    const { rerender } = render(
      <RealtimeCut
        cut={{ since: at(22, 22, 10), backAt: at(23, 8, 0) }}
        connecting={false}
        org="DEV-SB"
      />,
    );
    const said = (): string => screen.getByTestId('realtime-cut-back').textContent ?? '';
    expect(said()).toMatch(/\(Sep 22, 2026, 10:10\sPM – 8:00\sAM\)/u);

    rerender(
      <RealtimeCut
        cut={{ since: at(22, 22, 10), backAt: at(22, 22, 15) }}
        connecting={false}
        org="DEV-SB"
      />,
    );
    expect(said()).toMatch(/\(Sep 22, 2026, 10:10\sPM – Sep 22, 2026, 10:15\sPM\)/u);
    // Within a minute, that minute is given once.
    rerender(
      <RealtimeCut
        cut={{ since: at(23, 8, 0), backAt: at(23, 8, 0) }}
        connecting={false}
        org="DEV-SB"
      />,
    );
    expect(said()).toMatch(/\(8:00\sAM\)/u);
  });

  it('says nothing of a cut not over once the session no longer connects', () => {
    const { container } = render(
      <RealtimeCut cut={{ since: at(23, 13, 0) }} connecting={false} org="DEV-SB" />,
    );

    expect(container.textContent).toBe('');
  });
});
