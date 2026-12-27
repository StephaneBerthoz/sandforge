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

  it('says how to give an alias to each org the line names <alias>, and nothing of it otherwise', () => {
    const { rerender } = render(
      <AsCodeCopy
        line='npx sandforge clone --dry-run --source "<alias>" --target "<alias>"'
        testId="code"
        unaliased={['Example Workspace', '00D000000000001AAA']}
      />,
    );
    const note = screen.getByTestId('code-no-alias').textContent ?? '';
    expect(note).toContain('Example Workspace has no alias of its own');
    expect(note).toContain('00D000000000001AAA has no alias of its own');
    expect(note).toContain('sf alias set <alias>=<username>');
    rerender(<AsCodeCopy line="npx sandforge x --dry-run" testId="code" unaliased={[]} />);
    expect(screen.queryByTestId('code-no-alias')).toBeNull();
  });

  it('offers no resource where none says the run, and says what the line reads', () => {
    render(<AsCodeCopy line="npx sandforge x --dry-run" testId="code" note="It reads a.json." />);
    expect(screen.queryByTestId('code-yaml')).toBeNull();
    expect(screen.getByTestId('code-hint').textContent).toContain('--dry-run');
    expect(screen.getByTestId('code-hint').textContent).toContain('It reads a.json.');
  });

  it('says where the resource goes beside one alone', () => {
    const { rerender } = render(
      <AsCodeCopy line="npx sandforge x --dry-run" yaml={'resources: {}\n'} testId="code" />,
    );
    expect(screen.getByTestId('code-hint').textContent).toContain(
      'The resource goes under resources: in your sandforge.yaml',
    );
    rerender(<AsCodeCopy line="npx sandforge x --dry-run" testId="code" />);
    expect(screen.getByTestId('code-hint').textContent).not.toMatch(/resource/i);
  });
});
