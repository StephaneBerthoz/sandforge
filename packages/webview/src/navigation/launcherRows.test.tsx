import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../i18n';
import { AgentSetupRow, AgentforceTestDataRow } from './launcherRows';

describe('AgentforceTestDataRow', () => {
  it("names Seed's test data for an Agentforce agent as Seed's section does, and opens it", () => {
    const onOpen = vi.fn();
    render(<AgentforceTestDataRow onOpen={onOpen} />);

    fireEvent.click(screen.getByRole('button', { name: 'Test data for an Agentforce agent' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe('AgentSetupRow', () => {
  it('opens in place on the line and the entry to copy, and folds again', () => {
    render(<AgentSetupRow />);
    const toggle = screen.getByRole('button', { name: 'Use SandForge from your AI agent' });

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Copy the Claude Code command' })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const region = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(region).not.toBeNull();
    expect(region?.textContent).toContain('claude mcp add sandforge -- npx -y sandforge mcp');
    expect(screen.getByRole('button', { name: 'Copy for .mcp.json' })).toBeDefined();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBeNull();
  });
});
