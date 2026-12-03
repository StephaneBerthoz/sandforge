import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import '../../i18n';
import { AgentTile } from './AgentTile';
import { MCP_JSON_SNIPPET } from '../../components/ui/AgentMcpSetup';

describe('AgentTile', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('heads the tile with what it is for, and copies the .mcp.json entry from it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<AgentTile />);
    const tile = screen.getByTestId('home-agent-tile');

    expect(within(tile).getByRole('heading', { level: 3 }).textContent).toBe(
      'Use SandForge from your AI agent',
    );
    await act(async () => {
      fireEvent.click(within(tile).getByTestId('home-agent-setup-copy-json'));
    });
    expect(writeText).toHaveBeenCalledWith(MCP_JSON_SNIPPET);
    expect(within(tile).getByTestId('home-agent-setup-copied').textContent).toBe('Copied');
  });
});
