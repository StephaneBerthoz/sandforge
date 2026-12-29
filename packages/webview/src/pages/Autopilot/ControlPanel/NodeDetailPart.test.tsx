import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../../i18n';

const fetched = vi.hoisted(() => vi.fn());
vi.mock('./NodeDetail', async (importActual) => {
  fetched();
  return importActual();
});

import { ControlPanel } from './ControlPanel';

describe('<NodeDetailPart>', () => {
  it('is fetched once the tab of the object picked is opened, never with the progress of the run', async () => {
    render(<ControlPanel />);
    expect(screen.getByTestId('live-stats')).toBeDefined();
    expect(fetched).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('control-tab-node'));

    expect(await screen.findByTestId('node-detail-empty')).toBeDefined();
    expect(fetched).toHaveBeenCalledOnce();
  });
});
