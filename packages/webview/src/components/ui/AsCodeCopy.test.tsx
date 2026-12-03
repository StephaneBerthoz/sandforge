import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '../../i18n';
import { AsCodeCopy } from './AsCodeCopy';

describe('AsCodeCopy', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the line and copies it, and copies the resource apart', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(
      <AsCodeCopy line="npx sandforge seed --dry-run" yaml={'resources: {}\n'} testId="code" />,
    );

    expect(screen.getByTestId('code-text').textContent).toBe('npx sandforge seed --dry-run');
    await act(async () => {
      fireEvent.click(screen.getByTestId('code-line'));
    });
    expect(writeText).toHaveBeenLastCalledWith('npx sandforge seed --dry-run');
    expect(screen.getByTestId('code-line-copied').textContent).toBe('Copied');
    await act(async () => {
      fireEvent.click(screen.getByTestId('code-yaml'));
    });
    expect(writeText).toHaveBeenLastCalledWith('resources: {}\n');
  });

  it('offers no resource where none says the run, and says what the line reads', () => {
    render(<AsCodeCopy line="npx sandforge x --dry-run" testId="code" note="It reads a.json." />);
    expect(screen.queryByTestId('code-yaml')).toBeNull();
    expect(screen.getByTestId('code-hint').textContent).toContain('--dry-run');
    expect(screen.getByTestId('code-hint').textContent).toContain('It reads a.json.');
  });
});
