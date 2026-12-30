import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import '../../i18n';
import type { RealTimeSyncMetrics } from '@sandforge/shared';
import { CDCMetricsDashboard, formatUptime } from './CDCMetricsDashboard';
import { useCDCMetricsStore } from '../../stores/useCDCMetricsStore';
import { useCDCLiveStore } from '../../stores/useCDCLiveStore';

const postMessage = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useVSCodeApi', () => ({
  getVscodeApi: () => ({
    postMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

/** Create a fake metrics snapshot with sensible defaults. */
function fakeMetrics(overrides?: Partial<RealTimeSyncMetrics>): RealTimeSyncMetrics {
  return {
    eventsReceived: 100,
    eventsApplied: 95,
    eventsFailed: 5,
    recordsKept: 0,
    recordsHeld: 0,
    eventsPerMinute: 120,
    averageLagMs: 200,
    currentLagMs: 150,
    errorRate: 0.5,
    startedAt: '2026-03-27T10:00:00.000Z',
    lastEventAt: '2026-03-27T10:05:00.000Z',
    ...overrides,
  };
}

describe('CDCMetricsDashboard', () => {
  beforeEach(() => {
    useCDCMetricsStore.getState().reset();
    useCDCLiveStore.getState().reset();
    postMessage.mockClear();
  });

  /** How many times the host was asked for the counts. */
  const asked = (): number =>
    postMessage.mock.calls.filter(([sent]) => sent.payload.type === 'realtime:metrics').length;

  it('should render placeholder when no metrics available', () => {
    render(<CDCMetricsDashboard />);
    const dashboard = screen.getByTestId('cdc-metrics-dashboard');
    expect(dashboard.textContent).toContain('Start the stream to see its metrics');
  });

  it('should render all 6 metric cards when metrics are available', () => {
    useCDCMetricsStore.setState({ metrics: fakeMetrics(), metricsHistory: [fakeMetrics()] });
    useCDCLiveStore.setState({ status: 'syncing' });

    render(<CDCMetricsDashboard />);

    expect(screen.getByTestId('cdc-metric-throughput')).toBeDefined();
    expect(screen.getByTestId('cdc-metric-lag')).toBeDefined();
    expect(screen.getByTestId('cdc-metric-applied')).toBeDefined();
    expect(screen.getByTestId('cdc-metric-failed')).toBeDefined();
    expect(screen.getByTestId('cdc-metric-error-rate')).toBeDefined();
    expect(screen.getByTestId('cdc-metric-uptime')).toBeDefined();
  });

  it('counts the records written, those kept as the target has them and those still held', () => {
    const show = (counts: Partial<RealTimeSyncMetrics>): void =>
      useCDCMetricsStore.setState({ metrics: fakeMetrics(counts), metricsHistory: [] });
    show({ eventsApplied: 299, eventsFailed: 0 });
    useCDCLiveStore.setState({ status: 'syncing' });
    render(<CDCMetricsDashboard />);

    const card = screen.getByTestId('cdc-metric-applied');
    expect(card.textContent).toBe('Records Written299');
    expect(screen.getByTestId('cdc-metric-failed').textContent).toBe('Records Failed0');

    act(() => show({ eventsApplied: 299, eventsFailed: 0, recordsKept: 1, recordsHeld: 2 }));
    expect(screen.getByTestId('cdc-metric-kept').textContent).toBe('1 kept as the target has it');
    expect(screen.getByTestId('cdc-metric-held').textContent).toBe('2 held for a decision');
  });

  it('asks for the counts a last time once the session stops, and says the held records were never decided', () => {
    useCDCMetricsStore.setState({ metrics: fakeMetrics({ recordsHeld: 3 }), metricsHistory: [] });
    useCDCLiveStore.setState({ status: 'syncing', sessionId: 'session-1' });
    render(<CDCMetricsDashboard />);
    expect(asked()).toBe(1);

    act(() => useCDCLiveStore.setState({ status: 'disconnected', sessionId: null }));
    expect(asked()).toBe(2);
    // What the batch it finished as it stopped came to.
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'realtime:metrics:response',
            payload: { metrics: fakeMetrics({ eventsApplied: 97, recordsHeld: 2 }) },
          },
        }),
      );
    });

    expect(screen.getByTestId('cdc-metric-applied').textContent).toContain('Records Written97');
    expect(screen.getByTestId('cdc-metric-held').textContent).toBe(
      '2 not written: the session stopped before a decision',
    );
  });

  it('goes on counting for a session that gave up, whose held records can still be decided', () => {
    vi.useFakeTimers();
    try {
      useCDCMetricsStore.setState({ metrics: fakeMetrics({ recordsHeld: 1 }), metricsHistory: [] });
      useCDCLiveStore.setState({ status: 'error', sessionId: 'session-1' });
      render(<CDCMetricsDashboard />);
      expect(screen.getByTestId('cdc-metric-held').textContent).toBe('1 held for a decision');
      act(() => vi.advanceTimersByTime(5000));
      expect(asked()).toBe(2);

      // A start refused opened no session: nothing is left to decide.
      act(() => useCDCLiveStore.setState({ status: 'error', sessionId: null }));
      expect(screen.getByTestId('cdc-metric-held').textContent).toBe(
        '1 not written: the session stopped before a decision',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks nothing of the host while no session was counted', () => {
    render(<CDCMetricsDashboard />);
    expect(asked()).toBe(0);
  });

  it('should display correct evt/s throughput value', () => {
    useCDCMetricsStore.setState({
      metrics: fakeMetrics({ eventsPerMinute: 300 }),
      metricsHistory: [],
    });

    render(<CDCMetricsDashboard />);

    const throughput = screen.getByTestId('cdc-metric-throughput');
    expect(throughput.textContent).toBe('Throughput5 evt/s');
    expect(throughput.textContent).toContain('evt/s');
  });

  it('should apply green color for lag under 500ms', () => {
    useCDCMetricsStore.setState({
      metrics: fakeMetrics({ currentLagMs: 100 }),
      metricsHistory: [],
    });

    render(<CDCMetricsDashboard />);

    const lag = screen.getByTestId('cdc-metric-lag');
    const valueEl = lag.querySelector('.text-status-success');
    expect(valueEl).not.toBeNull();
  });

  it('should apply yellow color for lag between 500-2000ms', () => {
    useCDCMetricsStore.setState({
      metrics: fakeMetrics({ currentLagMs: 1000 }),
      metricsHistory: [],
    });

    render(<CDCMetricsDashboard />);

    const lag = screen.getByTestId('cdc-metric-lag');
    const valueEl = lag.querySelector('.text-status-warning');
    expect(valueEl).not.toBeNull();
  });

  it('should apply red color for lag over 2000ms', () => {
    useCDCMetricsStore.setState({
      metrics: fakeMetrics({ currentLagMs: 3000 }),
      metricsHistory: [],
    });

    render(<CDCMetricsDashboard />);

    const lag = screen.getByTestId('cdc-metric-lag');
    const valueEl = lag.querySelector('.text-status-error');
    expect(valueEl).not.toBeNull();
  });

  it('should apply green color for error rate under 1%', () => {
    useCDCMetricsStore.setState({ metrics: fakeMetrics({ errorRate: 0.5 }), metricsHistory: [] });

    render(<CDCMetricsDashboard />);

    const errorRate = screen.getByTestId('cdc-metric-error-rate');
    const valueEl = errorRate.querySelector('.text-status-success');
    expect(valueEl).not.toBeNull();
  });

  it('should apply red color for error rate over 5%', () => {
    useCDCMetricsStore.setState({ metrics: fakeMetrics({ errorRate: 10 }), metricsHistory: [] });

    render(<CDCMetricsDashboard />);

    const errorRate = screen.getByTestId('cdc-metric-error-rate');
    const valueEl = errorRate.querySelector('.text-status-error');
    expect(valueEl).not.toBeNull();
  });

  it('should render sparklines with correct SVG polyline when history has 2+ points', () => {
    const history = [fakeMetrics({ eventsPerMinute: 60 }), fakeMetrics({ eventsPerMinute: 120 })];
    useCDCMetricsStore.setState({ metrics: fakeMetrics(), metricsHistory: history });

    render(<CDCMetricsDashboard />);

    const sparklines = screen.getAllByTestId('sparkline');
    expect(sparklines.length).toBeGreaterThanOrEqual(1);
    const polyline = sparklines[0]?.querySelector('polyline');
    expect(polyline).not.toBeNull();
  });

  it('should display uptime in the uptime card', () => {
    useCDCMetricsStore.setState({
      metrics: fakeMetrics({ startedAt: new Date(Date.now() - 7200000).toISOString() }),
      metricsHistory: [],
    });

    render(<CDCMetricsDashboard />);

    const uptime = screen.getByTestId('cdc-metric-uptime');
    expect(uptime.textContent).toContain('h');
  });
});

describe('formatUptime', () => {
  it('should format seconds only', () => {
    expect(formatUptime(45)).toBe('45s');
  });

  it('should format minutes and seconds', () => {
    expect(formatUptime(135)).toBe('2min 15s');
  });

  it('should format hours, minutes, and seconds', () => {
    expect(formatUptime(8130)).toBe('2h 15min 30s');
  });

  it('should show 0min when hours present but no minutes', () => {
    expect(formatUptime(3605)).toBe('1h 0min 5s');
  });
});
