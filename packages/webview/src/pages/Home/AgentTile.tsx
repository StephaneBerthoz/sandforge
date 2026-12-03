import React from 'react';
import { useTranslation } from 'react-i18next';
import { SquareTerminal } from 'lucide-react';
import { BentoTile } from '../../components/ui/BentoGrid';
import { AgentMcpSetup } from '../../components/ui/AgentMcpSetup';

/**
 * Home's tile for an AI agent the user already has: the line that adds
 * SandForge's MCP server to Claude Code and the entry of a project's
 * `.mcp.json`, to copy, as the launcher gives them under Automate. Shown with
 * no org as with many: the agent names an org by its sf CLI alias.
 */
export const AgentTile: React.FC = () => {
  const { t } = useTranslation();
  return (
    <BentoTile colSpan={1} rowSpan={1}>
      <div className="flex h-full flex-col gap-3" data-testid="home-agent-tile">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
          <SquareTerminal className="h-4 w-4 shrink-0 text-hue-fuchsia" aria-hidden="true" />
          {t('sidePanel.agent.title')}
        </h3>
        <AgentMcpSetup testId="home-agent-setup" />
      </div>
    </BentoTile>
  );
};
