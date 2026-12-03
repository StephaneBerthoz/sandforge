import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { HealthGauge } from './HealthGauge';

describe('HealthGauge', () => {
  it('should render with data-testid', () => {
    render(<HealthGauge value={75} status="degraded" label="Degraded" />);
    expect(screen.getByTestId('health-gauge')).toBeDefined();
  });

  it('should display the value as text', () => {
    render(<HealthGauge value={85} status="healthy" label="Healthy" />);
    expect(screen.getByText('85')).toBeDefined();
  });

  it.each([
    // The health check's thresholds: healthy from 80, degraded from 50. The
    // gauge drew its own, from 81 and from 40, and called a critical 45
    // degraded beside a panel that said critical.
    { value: 80, status: 'healthy' as const, label: 'Sain', fill: 'fill-status-success' },
    { value: 45, status: 'critical' as const, label: 'Critique', fill: 'fill-status-error' },
    { value: 79, status: 'degraded' as const, label: 'Dégradé', fill: 'fill-status-warning' },
  ])(
    'names and colours $value as the status it is given, $status',
    ({ value, status, label, fill }) => {
      render(<HealthGauge value={value} status={status} label={label} />);
      expect(screen.getByText(label).getAttribute('class')).toContain(fill);
    },
  );

  it('should clamp value to 0-100 range (upper)', () => {
    render(<HealthGauge value={150} status="healthy" label="Healthy" />);
    expect(screen.getByText('100')).toBeDefined();
  });

  it('should clamp value to 0-100 range (lower)', () => {
    render(<HealthGauge value={-10} status="critical" label="Critical" />);
    expect(screen.getByText('0')).toBeDefined();
  });

  it('should render the SVG gauge arc', () => {
    render(<HealthGauge value={50} status="degraded" label="Degraded" />);
    expect(screen.getByTestId('health-gauge-arc')).toBeDefined();
  });

  it('should accept a custom size prop', () => {
    render(<HealthGauge value={70} status="degraded" label="Degraded" size={200} />);
    const svg = screen.getByTestId('health-gauge').querySelector('svg');
    expect(svg?.getAttribute('width')).toBe('200');
    expect(svg?.getAttribute('height')).toBe('200');
  });

  it('should accept a custom className', () => {
    render(<HealthGauge value={50} status="degraded" label="Degraded" className="my-class" />);
    const container = screen.getByTestId('health-gauge');
    expect(container.className).toContain('my-class');
  });
});
