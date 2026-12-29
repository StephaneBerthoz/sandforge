import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { useForgeStore } from '../../stores/useForgeStore';
import { excludedOn } from './forgeRunConfig';

/**
 * The objects a person left out of the run: named on the execution screen of a
 * run Clone directly started, which showed no Review, and on Review's Controls
 * tab, whose row counts them, each with the way to put it back.
 */
export const LeftOutByYou: React.FC<{ undo?: boolean }> = ({ undo = false }) => {
  const { t } = useTranslation();
  const config = useForgeStore((s) => s.config);
  const graph = useForgeStore((s) => s.graph);
  const undoDecision = useForgeStore((s) => s.undoDecision);
  const objects = config ? excludedOn(config, graph) : [];
  if (objects.length === 0) return null;
  if (!undo) {
    return (
      <p data-testid="forge-left-out-by-you" className="text-sm text-text-primary">
        <span className="text-text-secondary">{t('forgeRun.preview.leftOutByYou')}</span>{' '}
        {objects.join(', ')}
      </p>
    );
  }
  return (
    <section data-testid="forge-left-out-by-you" className="flex flex-col gap-2">
      <h3 className="font-semibold text-text-primary">{t('forgeRun.preview.leftOutByYou')}</h3>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {objects.map((object) => (
          <li key={object} className="flex items-center gap-2 text-text-primary">
            {object}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => undoDecision({ kind: 'object_excluded', object })}
              aria-label={t('forgeRun.gaps.undoLabel', {
                decision: t('forgeRun.gaps.kept.objectExcluded', { object }),
              })}
              data-testid={`forge-left-out-undo-${object}`}
            >
              {t('forgeRun.gaps.undo')}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
};
