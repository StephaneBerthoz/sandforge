import React from 'react';
import { useTranslation } from 'react-i18next';
import type { PipelineStep, PipelineStepType, PipelineSyncConfigInfo } from '@sandforge/shared';
import { Badge } from '../../components/ui/Badge';
import { EmptyState } from '../../components/ui/EmptyState';
import { Icon } from '../../components/ui/Icon';
import { stepBlocker, stepsReadStepRules } from './stepRunnability';
import type { StepPlace } from './stepRunnability';
import { useStepRulesWhen } from './stepRulesLoader';
import { isNewStepName, stepTypeLabel } from './stepTypeLabel';

/** PipelineCanvas component props. */
export interface PipelineCanvasProps {
  steps?: PipelineStep[];
  /** Whether a pipeline is open: the canvas says how to start one when none is. */
  hasPipeline?: boolean;
  selectedStepId?: string;
  onSelectStep?: (stepId: string) => void;
  onRemoveStep?: (stepId: string) => void;
  /** The ids of the orgs connected here: a step naming another org is marked. */
  orgIds?: ReadonlySet<string>;
  /** The variables the pipeline declares, which a Condition may test. */
  declared?: ReadonlySet<string>;
  /** The saved Sync configurations as the extension describes them, once it has. */
  syncConfigs?: readonly PipelineSyncConfigInfo[];
  /**
   * Everything else a step is checked against beside itself, as the page's
   * Run reads it: the templates, the Rewind steps as saved, the orgs' tiers.
   */
  around?: Omit<StepPlace, 'steps' | 'index'>;
  /**
   * Open the templates, offered while no pipeline is open: the empty canvas
   * was a blank page, and the templates, Sandbox Refresh Post-Processing
   * among them, sat on the last tab.
   */
  onBrowseTemplates?: () => void;
}

/**
 * The dot beside a step's name, in an identity hue per type. The type is also
 * written in the badge next to a step renamed from it, so types a shade apart
 * before (backup and restore) may share a hue. A type SandForge no longer has
 * gets the neutral dot.
 */
const STEP_COLORS: Partial<Record<PipelineStepType, string>> = {
  seed: 'bg-hue-green',
  sync: 'bg-hue-blue',
  backup: 'bg-hue-purple',
  restore: 'bg-hue-purple',
  anonymize: 'bg-hue-amber',
  delete: 'bg-hue-rose',
  compare: 'bg-hue-cyan',
  precheck: 'bg-hue-teal',
  notification: 'bg-hue-yellow',
  approval: 'bg-hue-orange',
  delay: 'bg-text-secondary',
  condition: 'bg-hue-indigo',
};

/** Visual pipeline canvas showing steps as connected nodes. */
export const PipelineCanvas: React.FC<PipelineCanvasProps> = ({
  steps = [],
  hasPipeline = steps.length > 0,
  selectedStepId,
  onSelectStep,
  onRemoveStep,
  orgIds,
  declared,
  syncConfigs,
  around,
  onBrowseTemplates,
}) => {
  const { t } = useTranslation();
  // A step is marked as the extension reads it, by rules that load on their own.
  useStepRulesWhen(stepsReadStepRules(steps));

  // It said "Drag a step to the canvas / Connect steps to define flow": the
  // page has no drag and drop, nothing connects steps, and before a pipeline
  // existed a click on a step did nothing that said so.
  if (steps.length === 0) {
    return (
      <div data-testid="pipeline-canvas" data-empty={hasPipeline ? 'no-steps' : 'no-pipeline'}>
        {hasPipeline ? (
          <EmptyState
            icon={<Icon name="tasklist" />}
            title={t('automation.canvasEmpty.noStepsTitle')}
            description={t('automation.canvasEmpty.noSteps')}
          />
        ) : (
          <EmptyState
            icon={<Icon name="project" />}
            title={t('automation.canvasEmpty.noPipelineTitle')}
            description={t('automation.canvasEmpty.noPipeline')}
            {...(onBrowseTemplates
              ? {
                  actionLabel: t('automation.canvasEmpty.browseTemplates'),
                  onAction: onBrowseTemplates,
                }
              : {})}
          />
        )}
      </div>
    );
  }

  return (
    <ol
      className="flex flex-col p-2"
      aria-label={t('automation.steps')}
      data-testid="pipeline-canvas"
    >
      {steps.map((step, index) => {
        const isSelected = step.id === selectedStepId;
        const colorClass = STEP_COLORS[step.type] ?? 'bg-text-secondary';
        // A saved pipeline, a Marketplace template or an AI draft can hold a
        // step the palette would not add: it is marked where it sits.
        const blocker = stepBlocker(step, orgIds, {
          declared,
          syncConfigs,
          ...around,
          steps,
          index,
        });

        // The node holds two buttons side by side, one that selects the step
        // and one that removes it. It used to be a role="button" div with the
        // remove button inside it: a control inside a control, which a screen
        // reader announces as one (axe: nested-interactive), and whose inner
        // click had to be kept from selecting the step as well.
        return (
          <li key={step.id} className="flex flex-col items-start">
            {index > 0 && <span aria-hidden="true" className="ml-4 h-3 w-0.5 bg-(--sf-border)" />}
            <div
              className={`flex items-center gap-2 px-3 py-2 rounded-lg border transition-colors ${
                isSelected ? 'border-(--sf-accent)' : 'border-(--sf-border)'
              }`}
            >
              <button
                type="button"
                className="flex items-center gap-2 text-left cursor-pointer"
                onClick={() => onSelectStep?.(step.id)}
                aria-current={isSelected ? 'true' : undefined}
                data-testid={`canvas-step-${step.id}`}
              >
                <span className={`w-2 h-2 rounded-full ${colorClass}`} />
                <span className="text-xs font-medium text-(--sf-text-primary)">{step.name}</span>
                {!isNewStepName(step.name, step.type, t) && (
                  <Badge variant="default">{stepTypeLabel(step.type, t)}</Badge>
                )}
                {step.continueOnError && (
                  <Badge variant="warning">{t('automation.continueOnError')}</Badge>
                )}
                {blocker !== undefined && (
                  <Badge
                    variant="warning"
                    title={t(`automation.runnability.${blocker}`)}
                    data-testid={`canvas-blocked-${step.id}`}
                  >
                    {blocker === 'noLongerSupported'
                      ? t('automation.runnability.noLongerSupportedBadge')
                      : t('automation.runnability.cannotRun')}
                  </Badge>
                )}
              </button>
              {onRemoveStep && (
                <button
                  type="button"
                  className="text-xs text-(--sf-text-secondary) hover:text-status-error"
                  onClick={() => onRemoveStep(step.id)}
                  aria-label={t('common.delete')}
                  data-testid={`remove-step-${step.id}`}
                >
                  ✕
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
};
