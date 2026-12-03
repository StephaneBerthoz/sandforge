import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '../../i18n';
import {
  AgentMcpSetup,
  CLAUDE_MCP_ADD_LINE,
  MCP_DOCS_URL,
  MCP_JSON_SNIPPET,
  MCP_NODE_FLOOR,
} from './AgentMcpSetup';

const REPO_ROOT = resolve(__dirname, '../../../../..');
const read = (path: string): string =>
  readFileSync(resolve(REPO_ROOT, path), 'utf8').replace(/\r\n/g, '\n');

describe('AgentMcpSetup', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the line it copies, and copies it, then the .mcp.json entry, saying each time once the host took it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<AgentMcpSetup testId="agent" />);

    expect(screen.getByTestId('agent-line').textContent).toBe(CLAUDE_MCP_ADD_LINE);
    expect(screen.getByTestId('agent-copied').textContent).toBe('');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy the Claude Code command' }));
    });
    expect(writeText).toHaveBeenLastCalledWith(CLAUDE_MCP_ADD_LINE);
    expect(screen.getByTestId('agent-copied').textContent).toBe('Copied');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy for .mcp.json' }));
    });
    expect(writeText).toHaveBeenLastCalledWith(MCP_JSON_SNIPPET);
    const hint = screen
      .getByRole('button', { name: 'Copy for .mcp.json' })
      .getAttribute('aria-describedby');
    expect(document.getElementById(hint ?? '')?.textContent).toBe(
      '.mcp.json, at the root of your project, is read by Claude Code and by GitHub Copilot in VS Code.',
    );
  });

  it('claims no copy the host refused', async () => {
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    render(<AgentMcpSetup testId="agent" />);

    await act(async () => {
      fireEvent.click(screen.getByTestId('agent-copy-line'));
    });

    expect(screen.getByTestId('agent-copied').textContent).toBe('');
  });

  it('starts the same command from .mcp.json as the line does', () => {
    const entry = (
      JSON.parse(MCP_JSON_SNIPPET) as {
        mcpServers: Record<string, { type: string; command: string; args: string[] }>;
      }
    ).mcpServers.sandforge;

    expect(entry?.type).toBe('stdio');
    expect(CLAUDE_MCP_ADD_LINE).toBe(
      `claude mcp add sandforge -- ${[entry?.command, ...(entry?.args ?? [])].join(' ')}`,
    );
  });

  it('gives the line and the entry the guide gives, and links the guide', () => {
    render(<AgentMcpSetup testId="agent" />);
    const guide = read('docs/mcp.md');

    expect(screen.getByTestId('agent-docs').getAttribute('href')).toBe(MCP_DOCS_URL);
    expect(MCP_DOCS_URL).toBe(
      'https://github.com/StephaneBerthoz/sandforge/blob/master/docs/mcp.md',
    );
    expect(guide).toContain(`\`\`\`sh\n${CLAUDE_MCP_ADD_LINE}\n\`\`\``);
    expect(guide).toContain(`\`\`\`json\n${MCP_JSON_SNIPPET}\`\`\``);
  });

  it('names the Node.js the npm package needs, as its build sets the floor', () => {
    const floor = /export const NODE_FLOOR = '(\d+)\.(\d+)\.\d+';/.exec(
      read('scripts/npm-package.mjs'),
    );
    expect(floor, 'scripts/npm-package.mjs sets its floor otherwise: re-point').not.toBeNull();
    render(<AgentMcpSetup testId="agent" />);

    expect(MCP_NODE_FLOOR).toBe(`${floor?.[1]}.${floor?.[2]}`);
    expect(screen.getByTestId('agent').textContent).toContain(`Node.js ${MCP_NODE_FLOOR} or later`);
  });
});
