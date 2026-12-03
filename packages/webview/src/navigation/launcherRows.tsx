import React, { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, ChevronDown, SquareTerminal } from 'lucide-react';
import { AgentMcpSetup } from '../components/ui/AgentMcpSetup';
import { cn } from '../theme';

/**
 * A row the launcher draws under a group's modules, in a smaller type: not a
 * module, so no star and no place among the favourites, Home's modules or
 * Help's; the look of "Needs a second org" under Copy between orgs.
 */
const UNDER_ROW = cn(
  'flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left w-full min-w-0',
  'text-[11px] leading-tight text-text-secondary hover:text-text-primary hover:bg-surface-1',
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--sf-accent)',
);

/** Props of {@link AgentforceTestDataRow}. */
export interface AgentforceTestDataRowProps {
  /** Open Seed on its test data for an Agentforce agent. */
  onOpen: () => void;
}

/**
 * Under Fill an org, Seed's test data for an Agentforce agent, which opens
 * Seed on it. It sat under Seed's template gallery, and nothing outside Seed
 * named it: neither the launcher, nor Home, nor the README.
 */
export const AgentforceTestDataRow: React.FC<AgentforceTestDataRowProps> = ({ onOpen }) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className={UNDER_ROW}
      onClick={onOpen}
      data-testid="sidepanel-agentforce-test-data"
    >
      <Bot className="w-4 h-4 shrink-0 text-hue-green" aria-hidden="true" />
      <span className="min-w-0 break-words">{t('sidePanel.agentforceTestData')}</span>
    </button>
  );
};

/**
 * Under Automate, how an AI agent the user already has reaches SandForge:
 * folded to one row, the column being narrow, and opened in place on the
 * line and the entry to copy, with the guide. The region it opens is named
 * by `aria-controls` only while it is drawn.
 */
export const AgentSetupRow: React.FC = () => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const regionId = useId();
  return (
    <>
      <button
        type="button"
        className={UNDER_ROW}
        onClick={() => setOpen((was) => !was)}
        aria-expanded={open}
        aria-controls={open ? regionId : undefined}
        data-testid="sidepanel-agent-toggle"
      >
        <SquareTerminal className="w-4 h-4 shrink-0 text-hue-fuchsia" aria-hidden="true" />
        <span className="min-w-0 flex-1 break-words">{t('sidePanel.agent.title')}</span>
        <ChevronDown
          className={cn('w-3 h-3 shrink-0 transition-transform', open && 'rotate-180')}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div id={regionId} className="px-2.5 pb-1.5">
          <AgentMcpSetup testId="sidepanel-agent-setup" />
        </div>
      )}
    </>
  );
};
