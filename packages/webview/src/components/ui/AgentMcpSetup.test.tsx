import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { OrgSafetyTier, SF_ALIAS_RE, type SalesforceOrg } from '@sandforge/shared';
import '../../i18n';
import { useOrgStore } from '../../stores/useOrgStore';
import {
  AgentMcpSetup,
  CLAUDE_MCP_ADD_LINE,
  MCP_DOCS_URL,
  MCP_JSON_SNIPPET,
  MCP_NODE_FLOOR,
  MCP_WRITE_ORGS_URL,
  claudeMcpAddLineOf,
  mcpInstallLink,
  mcpJsonSnippetOf,
  writeOrgOf,
} from './AgentMcpSetup';

const REPO_ROOT = resolve(__dirname, '../../../../..');
const read = (path: string): string =>
  readFileSync(resolve(REPO_ROOT, path), 'utf8').replace(/\r\n/g, '\n');

function org(overrides: Partial<SalesforceOrg>): SalesforceOrg {
  return {
    id: 'org-1',
    alias: 'DEV',
    username: 'dev@example.com',
    instanceUrl: 'https://example.my.salesforce.com',
    orgId: '00D000000000001',
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.MEDIUM,
    appearance: { color: '#4a9eff', icon: '', position: 0 },
    metadata: { apiVersion: '66.0', edition: 'Enterprise Edition' },
    status: 'connected',
    lastConnected: '2026-10-01T09:00:00.000Z',
    tags: [],
    ...overrides,
  };
}

/** The org selected in the panel, or none. */
function selected(chosen: SalesforceOrg | undefined): void {
  useOrgStore.setState({ orgs: chosen ? [chosen] : [], selectedOrgId: chosen?.id ?? null });
}

/** The arguments of `npx` the copied entry starts the server with. */
const argsOf = (snippet: string): string[] =>
  (JSON.parse(snippet) as { mcpServers: Record<string, { args: string[] }> }).mcpServers.sandforge
    ?.args ?? [];

/** The server an editor's install link adds, read back from the link. */
function serverOf(href: string, scheme: string): { name: string; command: string; args: string[] } {
  const prefix = `${scheme}:mcp/install?`;
  expect(href.startsWith(prefix), href).toBe(true);
  return JSON.parse(decodeURIComponent(href.slice(prefix.length))) as {
    name: string;
    command: string;
    args: string[];
  };
}

describe('AgentMcpSetup', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    selected(undefined);
    delete (window as { __SANDFORGE_URI_SCHEME__?: unknown }).__SANDFORGE_URI_SCHEME__;
  });

  it('in VS Code, leads with the editor’s own link, which adds the server of the line it shows, a sandbox selected or none', () => {
    (window as { __SANDFORGE_URI_SCHEME__?: unknown }).__SANDFORGE_URI_SCHEME__ = 'vscode';
    for (const chosen of [undefined, org({ alias: 'DEV' })]) {
      selected(chosen);
      const { unmount } = render(<AgentMcpSetup testId="agent" />);

      const link = screen.getByRole('link', { name: 'Add to VS Code for GitHub Copilot' });
      const server = serverOf(link.getAttribute('href') ?? '', 'vscode');
      expect(
        `claude mcp add ${server.name} -- ${[server.command, ...server.args].join(' ')}`,
        chosen?.alias ?? 'no org selected',
      ).toBe(screen.getByTestId('agent-line').textContent);
      expect(
        document.getElementById(link.getAttribute('aria-describedby') ?? '')?.textContent,
      ).toBe(
        'VS Code shows you the server before it adds it. If nothing opens, copy the command or the .mcp.json entry below.',
      );
      // The two copies stay, for what the link does not reach.
      expect(screen.getByTestId('agent-copy-line')).toBeTruthy();
      expect(screen.getByTestId('agent-copy-json')).toBeTruthy();
      unmount();
    }
  });

  it('says on the button, in every language, that it adds the server for GitHub Copilot', () => {
    for (const locale of ['en', 'fr', 'de', 'es', 'pt-BR', 'ja']) {
      const strings = JSON.parse(read(`packages/webview/src/i18n/locales/${locale}.json`)) as {
        sidePanel: { agent: { addToVsCode: string } };
      };

      // VS Code's own MCP list, which Copilot reads; Claude Code reads the line and .mcp.json.
      expect(strings.sidePanel.agent.addToVsCode, locale).toContain('GitHub Copilot');
    }
  });

  it('builds the link on the Insiders’ own scheme, and offers none in an editor whose scheme it does not know', () => {
    expect(mcpInstallLink('vscode-insiders')?.startsWith('vscode-insiders:mcp/install?')).toBe(
      true,
    );
    expect(mcpInstallLink('cursor')).toBeUndefined();
    expect(mcpInstallLink(undefined)).toBeUndefined();

    (window as { __SANDFORGE_URI_SCHEME__?: unknown }).__SANDFORGE_URI_SCHEME__ = 'cursor';
    render(<AgentMcpSetup testId="agent" />);

    expect(screen.queryByTestId('agent-install')).toBeNull();
    expect(screen.getByTestId('agent-copy-line')).toBeTruthy();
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

  it('holds the server to the selected sandbox in the line and the entry it copies, and says so', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    selected(org({ alias: 'DEV' }));
    render(<AgentMcpSetup testId="agent" />);

    const held = `${CLAUDE_MCP_ADD_LINE} --write-orgs DEV`;
    expect(screen.getByTestId('agent-line').textContent).toBe(held);
    expect(screen.getByTestId('agent-writes-to').textContent).toBe(
      'The agent can read any org you are signed in to; it writes only to DEV. Add others with commas.',
    );
    expect(screen.queryByTestId('agent-writes-any')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId('agent-copy-line'));
    });
    expect(writeText).toHaveBeenLastCalledWith(held);
    await act(async () => {
      fireEvent.click(screen.getByTestId('agent-copy-json'));
    });
    expect(argsOf(writeText.mock.lastCall?.[0] as string)).toEqual([
      ...argsOf(MCP_JSON_SNIPPET),
      '--write-orgs',
      'DEV',
    ]);
  });

  it('holds it to a scratch org and a Developer Edition org, never to a production or a Staging org', () => {
    expect(writeOrgOf(org({ alias: 'SCRATCH', orgType: 'Scratch' }))).toBe('SCRATCH');
    expect(
      writeOrgOf(
        org({
          alias: 'PLAY',
          orgType: 'Production',
          metadata: { apiVersion: '66.0', edition: 'Developer Edition' },
        }),
      ),
    ).toBe('PLAY');
    expect(writeOrgOf(org({ alias: 'PROD', orgType: 'Production' }))).toBeUndefined();
    expect(writeOrgOf(org({ alias: 'UAT', staging: true }))).toBeUndefined();
    expect(writeOrgOf(undefined)).toBeUndefined();
    // An alias the server's --write-orgs would refuse, which would stop it from starting.
    expect(writeOrgOf(org({ alias: 'my sandbox' }))).toBeUndefined();
    expect(writeOrgOf(org({ alias: '-dev' }))).toBeUndefined();
  });

  it('holds the server to no org the CLI holds no alias for, and says how to give it one', () => {
    // The panel names such an org by its username, which no call of the agent names: the orgs
    // tool lists no org by it, and asks the person for an alias the line would not hold.
    expect(
      writeOrgOf(org({ alias: 'dev@example.com', username: 'dev@example.com' })),
    ).toBeUndefined();
    expect(writeOrgOf(org({ alias: 'ci+dev@example.com' }))).toBeUndefined();
    selected(org({ alias: 'dev@example.com', username: 'dev@example.com' }));
    render(<AgentMcpSetup testId="agent" />);

    expect(screen.getByTestId('agent-line').textContent).toBe(CLAUDE_MCP_ADD_LINE);
    expect(screen.getByTestId('agent-no-alias').textContent).toBe(
      'The selected org has no alias the agent can name: give it one with ' +
        'sf alias set DEV=dev@example.com, then add --write-orgs DEV to the command.',
    );
    expect(screen.getByTestId('agent-writes-any')).toBeTruthy();
    expect(screen.queryByTestId('agent-writes-to')).toBeNull();
  });

  it("copies today's line when no org it may write to is selected, and links how to name one", () => {
    selected(org({ alias: 'PROD', orgType: 'Production', safetyTier: OrgSafetyTier.CRITICAL }));
    render(<AgentMcpSetup testId="agent" />);

    expect(screen.getByTestId('agent-line').textContent).toBe(CLAUDE_MCP_ADD_LINE);
    expect(screen.getByTestId('agent-writes-any').textContent).toBe(
      'As copied, the agent can write to any org you are signed in to, a production org excepted. ' +
        'Choose the orgs it writes to',
    );
    expect(screen.getByTestId('agent-write-orgs-docs').getAttribute('href')).toBe(
      MCP_WRITE_ORGS_URL,
    );
    expect(read('docs/mcp.md')).toContain('\n## The orgs it writes to\n');
    expect(screen.queryByTestId('agent-writes-to')).toBeNull();
    expect(screen.queryByTestId('agent-no-alias')).toBeNull();
  });

  it('gives the server an org list it reads back as the one org selected', () => {
    for (const alias of ['DEV', 'ci+dev_1', 'my_sb.2']) {
      const args = argsOf(mcpJsonSnippetOf(alias));
      const list = args[args.indexOf('--write-orgs') + 1] ?? '';

      expect(list.split(','), alias).toEqual([alias]);
      expect(SF_ALIAS_RE.test(list), alias).toBe(true);
      expect(claudeMcpAddLineOf(alias)).toBe(`claude mcp add sandforge -- npx ${args.join(' ')}`);
    }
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
