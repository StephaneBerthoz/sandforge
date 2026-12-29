import React from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore, type ModuleRoute } from '../stores/useAppStore';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';

/** Props for BackToOwnPage. */
export interface BackToOwnPageProps {
  /** The module whose panel this is. */
  moduleId: string;
  /** The page it shows. */
  route: string;
}

/**
 * The way back of a panel that shows another page than its own: a step of
 * Back into service opens Checkpoints in the same tab, Home opens any module,
 * and nothing led back but the command palette. Shown over every page a panel
 * can go on to, and on none of its own.
 */
export const BackToOwnPage: React.FC<BackToOwnPageProps> = ({ moduleId, route }) => {
  const { t } = useTranslation();
  const navigate = useAppStore((s) => s.navigate);
  if (route === moduleId) return null;
  const page = t(`nav.${moduleId}`, { defaultValue: moduleId });
  return (
    <nav
      aria-label={t('bridge.away.label')}
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-subtle bg-surface-1 px-4 py-1 text-xs text-text-secondary"
      data-testid="panel-away"
    >
      <Button
        variant="ghost"
        size="sm"
        icon={<Icon name="arrow-left" />}
        onClick={() => navigate(moduleId as ModuleRoute)}
        data-testid="panel-away-back"
      >
        {t('bridge.away.back', { page })}
      </Button>
      <span>
        {t('bridge.away.opened', { shown: t(`nav.${route}`, { defaultValue: route }), page })}
      </span>
    </nav>
  );
};
