import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { cn } from '../../theme';

/** The line that adds the server to Claude Code, as docs/mcp.md and `sandforge mcp --help` give it. */
export const CLAUDE_MCP_ADD_LINE = 'claude mcp add sandforge -- npx -y sandforge mcp';

/**
 * The server's entry in a project's `.mcp.json`, the file Claude Code and
 * GitHub Copilot in VS Code read: the same command as the line above.
 */
export const MCP_JSON_SNIPPET = `{
  "mcpServers": {
    "sandforge": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "sandforge", "mcp"]
    }
  }
}
`;

/** The guide to the server, at the address the README links it by. */
export const MCP_DOCS_URL = 'https://github.com/StephaneBerthoz/sandforge/blob/master/docs/mcp.md';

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

/** Props of {@link AgentMcpSetup}. */
export interface AgentMcpSetupProps {
  /** What the test ids of its parts begin with. */
  testId: string;
}

/**
 * How an AI agent the user already has reaches SandForge: the line that adds
 * its MCP server to Claude Code and the entry of a project's `.mcp.json`, each
 * copied by a button, and the guide. The server's tools were reachable only
 * by a person who found docs/mcp.md, while the panel offered the AI
 * Assistant's chat, which sees no org and no run.
 *
 * Nothing is declared to the editor: the extension gives a model no tool, and
 * the person adds the server to the agent of their choice. Nothing is claimed
 * copied when the host refuses the clipboard. The launcher draws it under
 * Automate, Home in a tile of its own: its words are in `sidePanel`, which
 * both load.
 */
export const AgentMcpSetup: React.FC<AgentMcpSetupProps> = ({ testId }) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<Copied>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    },
    [],
  );
  const copy = useCallback((what: Exclude<Copied, null>) => {
    const clipboard: Clipboard | undefined = navigator.clipboard;
    if (!clipboard) return;
    void clipboard.writeText(what === 'line' ? CLAUDE_MCP_ADD_LINE : MCP_JSON_SNIPPET).then(
      () => {
        setCopied(what);
        if (resetTimer.current) clearTimeout(resetTimer.current);
        resetTimer.current = setTimeout(() => setCopied(null), 2000);
      },
      () => {
        // Refused by the host: no copy is claimed that never happened.
      },
    );
  }, []);

  return (
    <div className="flex flex-col gap-2 text-xs" data-testid={testId}>
      <p className="text-text-secondary">{t('sidePanel.agent.desc', { node: MCP_NODE_FLOOR })}</p>
      <code
        className="block rounded-sm bg-surface-2 px-2 py-1 font-mono text-[11px] text-text-primary break-all"
        data-testid={`${testId}-line`}
      >
        {CLAUDE_MCP_ADD_LINE}
      </code>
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
