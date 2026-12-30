import React from 'react';
import { useTranslation } from 'react-i18next';

export interface TokenBudgetState {
  sessionId: string;
  used: { input: number; output: number; cacheRead: number; cacheCreate: number; total: number };
  budget: number;
  percent: number;
  state: 'ok' | 'warn' | 'exceeded';
}

export interface TokenBudgetIndicatorProps {
  state: TokenBudgetState | null;
}

/**
 * Mini horizontal bar + numeric label showing how much of the AI token budget
 * is used: one counter for the window, shared by every AI feature. Renders
 * nothing when `state` is null (the host has not reported the budget yet).
 * Bar colour: green / yellow / red.
 *
 * `aria-live='polite'` so screen readers announce major state transitions.
 */
export const TokenBudgetIndicator: React.FC<TokenBudgetIndicatorProps> = ({ state }) => {
  const { t } = useTranslation();
  if (!state) return null;

  const colour =
    state.state === 'exceeded'
      ? 'bg-(--sf-error)'
      : state.state === 'warn'
        ? 'bg-(--sf-warning)'
        : 'bg-(--sf-success)';

  // Bar visual width clamped to 0..100; raw used.total still shown in label.
  const barWidth = Math.min(100, Math.max(0, state.percent));

  const { total, input, output, cacheRead, cacheCreate } = state.used;
  const tooltip = t('ai.tokenBudget.detail', { input, output, cacheRead, cacheCreate });

  return (
    <div
      aria-live="polite"
      data-testid="ai-token-budget-indicator"
      data-state={state.state}
      className="inline-flex items-center gap-2 text-xs"
      title={tooltip}
    >
      <div className="relative w-[100px] h-2 bg-(--sf-border-subtle) rounded-sm">
        <div
          className={`absolute left-0 top-0 h-full rounded-sm ${colour}`}
          style={{ width: `${barWidth}%` }}
        />
      </div>
      <span data-testid="ai-token-budget-label" className="font-mono">
        {t('ai.tokenBudget.used', { used: total, budget: state.budget })}
      </span>
    </div>
  );
};
