import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { MonitorKpiRow } from './MonitorKpiRow';

const limit = (name: string, max: number, remaining: number) => ({
  name,
  max,
  remaining,
  usedPercent: Math.round(((max - remaining) / max) * 100),
});

function row(storage: [number, number], files: [number, number]): string {
  const { container } = render(
    <MonitorKpiRow
      orgHealthStatus={undefined}
      apiLimit={limit('DailyApiRequests', 15_000, 15_000)}
      storageLimit={limit('DataStorageMB', ...storage)}
      fileStorageLimit={limit('FileStorageMB', ...files)}
      trends={{}}
      activeAlertsCount={0}
      isRefreshing={false}
    />,
  );
  return container.textContent.replace(/\s/g, ' ');
}

describe('MonitorKpiRow', () => {
  it('says the storage of a small org in megabytes', () => {
    // A Developer Edition holds 5 MB of data: the card read "0.0 GB / 0.0 GB".
    const text = row([5, 1], [20, 19]);
    expect(text).toContain('4.0 MB/ 5.0 MB');
    expect(text).toContain('1.0 MB/ 20.0 MB');
    expect(text).not.toContain('GB');
  });

  it('says the storage of a large one in gigabytes', () => {
    expect(row([10_240, 5120], [204_800, 102_400])).toContain('5.0 GB/ 10.0 GB');
    expect(screen.getByTestId('kpi-row')).toBeDefined();
  });
});
