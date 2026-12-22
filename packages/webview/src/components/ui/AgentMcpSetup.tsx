import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { SF_ALIAS_RE, guardTierOf, type SalesforceOrg } from '@sandforge/shared';
import { cn } from '../../theme';
import { selectSelectedOrg, useOrgStore } from '../../stores/useOrgStore';

/**
 * The words after `npx` that start the server, held to `writeOrg` when one is
 * given: those of the line, of the entry and of the editor's install link.
 */
function serverArgs(writeOrg: string | undefined): string[] {
  return ['-y', 'sandforge', 'mcp', ...(writeOrg !== undefined ? ['--write-orgs', writeOrg] : [])];
}

/** The line that adds the server to Claude Code, held to `writeOrg` when one is given. */
export function claudeMcpAddLineOf(writeOrg?: string): string {
  return `claude mcp add sandforge -- npx ${serverArgs(writeOrg).join(' ')}`;
}

/**
 * The server's entry in a project's `.mcp.json`, the file Claude Code and
 * GitHub Copilot in VS Code read: the same command as the line, held to
 * `writeOrg` when one is given.
 */
export function mcpJsonSnippetOf(writeOrg?: string): string {
  const args = serverArgs(writeOrg)
    .map((word) => JSON.stringify(word))
    .join(', ');
  return `{
  "mcpServers": {
    "sandforge": {
      "type": "stdio",
      "command": "npx",
      "args": [${args}]
    }
  }
}
`;
}

/** The line that adds the server to Claude Code, as docs/mcp.md and `sandforge mcp --help` give it. */
export const CLAUDE_MCP_ADD_LINE = claudeMcpAddLineOf();

/** The server's entry in a project's `.mcp.json`, as docs/mcp.md gives it. */
export const MCP_JSON_SNIPPET = mcpJsonSnippetOf();

type AgentOrg = Pick<SalesforceOrg, 'alias' | 'username' | 'orgType' | 'metadata' | 'staging'>;

/** Whether SandForge writes to the org without a production org's guards. */
function agentMayWrite(org: AgentOrg): boolean {
  const tier = guardTierOf(org);
  return tier === 'development' || tier === 'scratch';
}

/**
 * Whether the panel names the org by its username, the CLI holding no alias
 * for it: no call of an agent names it so, the server's `orgs` lists no org
 * by a username, and has the person give it an alias the line would not hold.
 */
function namedByUsername(org: AgentOrg): boolean {
  return org.alias === org.username || org.alias.includes('@');
}

/**
 * The org the copied lines hold the server to: the one selected in the panel,
 * when SandForge writes there without a production org's guards (a sandbox not
 * marked Staging, a scratch org, a Developer Edition org) and its alias is one
 * the server's `--write-orgs` reads and an agent names. None otherwise: the
 * lines then let the agent write to any org but a production, as they always
 * did, and the panel says so. The server reads its list with the same pattern.
 */
export function writeOrgOf(org: AgentOrg | undefined): string | undefined {
  if (org === undefined || !agentMayWrite(org) || namedByUsername(org)) return undefined;
  return SF_ALIAS_RE.test(org.alias) ? org.alias : undefined;
}

/** The username of the org selected, one the agent may write to that has no alias to hold the lines to. */
export function unaliasedOf(org: AgentOrg | undefined): string | undefined {
  return org !== undefined && agentMayWrite(org) && namedByUsername(org) ? org.username : undefined;
}

/** The editors whose own link adds an MCP server, by their URI schemes: VS Code and its Insiders. */
const MCP_INSTALL_SCHEMES: ReadonlySet<string> = new Set(['vscode', 'vscode-insiders']);

/**
 * The link that has the editor add the server, `<scheme>:mcp/install?{json}`
 * as VS Code documents it: the editor shows the server to the person, who
 * adds it or not. Its words are the line's (`serverArgs`), held to the same
 * org, so the server the button adds is the one the panel shows under it. A
 * webview opens a link of the editor's own scheme, so the host relays
 * nothing. None for another editor, whose scheme may route it nowhere.
 */
export function mcpInstallLink(scheme: unknown, writeOrg?: string): string | undefined {
  if (typeof scheme !== 'string' || !MCP_INSTALL_SCHEMES.has(scheme)) return undefined;
  const server = { name: 'sandforge', command: 'npx', args: serverArgs(writeOrg) };
  return `${scheme}:mcp/install?${encodeURIComponent(JSON.stringify(server))}`;
}

/** The editor's URI scheme, as the webview's shell announces it (`vscode.env.uriScheme`). */
function editorUriScheme(): unknown {
  return (window as { __SANDFORGE_URI_SCHEME__?: unknown }).__SANDFORGE_URI_SCHEME__;
}

/** The guide to the server, at the address the README links it by. */
export const MCP_DOCS_URL = 'https://github.com/StephaneBerthoz/sandforge/blob/master/docs/mcp.md';

/** The guide's section on holding the server to some orgs. */
export const MCP_WRITE_ORGS_URL = `${MCP_DOCS_URL}#the-orgs-it-writes-to`;

/** The Node.js the `sandforge` npm package needs, as `npx` runs it: the floor of its `engines`. */
export const MCP_NODE_FLOOR = '20.19';

/** What was copied last, said beside the buttons. */
type Copied = 'line' | 'json' | null;

/** The look of its two buttons: secondary, in the launcher's narrow column as on Home. */
const COPY_BUTTON = cn(
  'rounded-md border border-subtle bg-surface-2 px-2 py-1 text-left text-[11px] leading-tight',
  'text-text-primary hover:bg-surface-3 min-w-0 break-words',
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--sf-accent)',
);

/** The look of the install link: the editor's primary button, the one gesture the panel leads with. */
const INSTALL_LINK = cn(
  'inline-flex items-center self-start rounded-sm px-2 py-1 text-[11px] font-medium leading-tight',
  'bg-(--vscode-button-background,#0e639c) text-(--vscode-button-foreground,#fff)',
  'hover:bg-(--vscode-button-hoverBackground,#1177bb) no-underline',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--sf-accent)',
);

/** Props of {@link AgentMcpSetup}. */
export interface AgentMcpSetupProps {
  /** What the test ids of its parts begin with. */
  testId: string;
}

/**
 * How an AI agent the user already has reaches SandForge: in VS Code, the
 * editor's own link that adds the MCP server for GitHub Copilot; the line
 * that adds it to Claude Code and the entry of a project's `.mcp.json`, each
 * copied by a button; and the guide. The server's tools were reachable only
 * by a person who found docs/mcp.md, while the panel offered the AI
 * Assistant's chat, which sees no org and no run.
 *
 * Both hold the server to the org selected in the panel when it is one the
 * agent may write to (`writeOrgOf`): copied as they were, a first user's
 * agent could write to every org they had signed in to, a shared UAT among
 * them.
 *
 * Nothing is declared to the editor: the extension gives a model no tool, and
 * the person adds the server to the agent of their choice, VS Code's link
 * included, which shows the server before it adds it. Nothing is claimed
 * copied when the host refuses the clipboard. The launcher draws it under
 * Automate, Home in a tile of its own: its words are in `sidePanel`, which
 * both load.
 */
export const AgentMcpSetup: React.FC<AgentMcpSetupProps> = ({ testId }) => {
  const { t } = useTranslation();
  const selectedOrg = useOrgStore(selectSelectedOrg);
  const writeOrg = writeOrgOf(selectedOrg);
  const unaliased = unaliasedOf(selectedOrg);
  const line = claudeMcpAddLineOf(writeOrg);
  const snippet = mcpJsonSnippetOf(writeOrg);
  const [copied, setCopied] = useState<Copied>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    },
    [],
  );
  const copy = useCallback(
    (what: Exclude<Copied, null>) => {
      const clipboard: Clipboard | undefined = navigator.clipboard;
      if (!clipboard) return;
      void clipboard.writeText(what === 'line' ? line : snippet).then(
        () => {
          setCopied(what);
          if (resetTimer.current) clearTimeout(resetTimer.current);
          resetTimer.current = setTimeout(() => setCopied(null), 2000);
        },
        () => {
          // Refused by the host: no copy is claimed that never happened.
        },
      );
    },
    [line, snippet],
  );

  const installLink = mcpInstallLink(editorUriScheme(), writeOrg);

  return (
    <div className="flex flex-col gap-2 text-xs" data-testid={testId}>
      <p className="text-text-secondary">{t('sidePanel.agent.desc', { node: MCP_NODE_FLOOR })}</p>
      {installLink && (
        <>
          <a
            href={installLink}
            className={INSTALL_LINK}
            aria-describedby={`${testId}-install-hint`}
            data-testid={`${testId}-install`}
          >
            {t('sidePanel.agent.addToVsCode')}
          </a>
          <p id={`${testId}-install-hint`} className="text-[11px] text-text-secondary">
            {t('sidePanel.agent.addHint')}
          </p>
        </>
      )}
      <code
        className="block rounded-sm bg-surface-2 px-2 py-1 font-mono text-[11px] text-text-primary break-all"
        data-testid={`${testId}-line`}
      >
        {line}
      </code>
      {writeOrg !== undefined ? (
        <p className="text-[11px] text-text-secondary" data-testid={`${testId}-writes-to`}>
          {t('sidePanel.agent.writesTo', { alias: writeOrg })}
        </p>
      ) : (
        <p className="text-[11px] text-text-secondary" data-testid={`${testId}-writes-any`}>
          {t('sidePanel.agent.writesAny')}{' '}
          <a
            href={MCP_WRITE_ORGS_URL}
            target="_blank"
            rel="noreferrer"
            className="text-text-primary underline"
            data-testid={`${testId}-write-orgs-docs`}
          >
            {t('sidePanel.agent.chooseOrgs')}
          </a>
        </p>
      )}
      {unaliased !== undefined && (
        <p className="text-[11px] text-text-secondary" data-testid={`${testId}-no-alias`}>
          {t('sidePanel.agent.noAlias', { username: unaliased })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          className={COPY_BUTTON}
          onClick={() => copy('line')}
          data-testid={`${testId}-copy-line`}
        >
          {t('sidePanel.agent.copyClaude')}
        </button>
        <button
          type="button"
          className={COPY_BUTTON}
          onClick={() => copy('json')}
          aria-describedby={`${testId}-json-hint`}
          data-testid={`${testId}-copy-json`}
        >
          {t('sidePanel.agent.copyMcpJson')}
        </button>
        <span role="status" className="text-text-secondary" data-testid={`${testId}-copied`}>
          {copied ? t('sidePanel.agent.copied') : ''}
        </span>
      </div>
      <p id={`${testId}-json-hint`} className="text-[11px] text-text-secondary">
        {t('sidePanel.agent.mcpJsonHint')}
      </p>
      {/* In the text's own colour, told apart by its underline and its icon,
          as the error hints' links are: the theme's link blue does not read
          4.5:1 on every surface. */}
      <a
        href={MCP_DOCS_URL}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 self-start text-text-primary underline"
        data-testid={`${testId}-docs`}
      >
        {t('sidePanel.agent.docs')}
        <ExternalLink size={10} aria-hidden="true" className="shrink-0" />
      </a>
    </div>
  );
};
