import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../theme';
import { useHeldFailure } from '../../hooks/useHeldFailure';
import { CheckpointFirstOption } from '../../components/ui/CheckpointFirstOption';
import { InfoTooltip } from '../../components/ui/InfoTooltip';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { useSeedWizardStore } from '../../stores/useSeedWizardStore';
import { SeedRelationsEditor } from './SeedRelationsEditor';
import { SeedRecordTypePicker } from './SeedRecordTypePicker';
import type { ObjectFieldConfig } from './Step3_ConfigureFields';
import type { SeedVolumes } from './seedRelationDrafts';
import { personaName } from './Persona/personaText';
import { SeedAutomationNotice } from './SeedAutomationNotice';
import { SeedContactPointRulesNotice } from './SeedContactPointRulesNotice';
import { writtenBy } from './contactPointRules';
import type { SeedAutomationState } from './useSeedAutomation';
import { SeedLocalePicker } from './SeedLocalePicker';
import { TemplateContactPointsOption } from './TemplateContactPointsOption';
import type { ContactPointsObject } from './templateContactPoints';
import type { RunCheckpointInfo, SeedFitProposal } from '@sandforge/shared';
import { SeedFitProposalCard } from './SeedFitProposal';
import { keyboardGoesOn } from '../../hooks/useOutcomeFocus';

/** Props for the SeedExecuteStep section. */
export interface SeedExecuteStepProps {
  /** Whether the seed execution mutation is in flight. */
  isRunning: boolean;
  /** Whether the configure step was auto-skipped (shows the defaults banner). */
  configSkipped: boolean;
  /** Jump back to the configure step and clear the skipped flag. */
  onCustomize: () => void;
  /** Whether every selected object has been described; the run waits for it. */
  fieldsReady: boolean;
  /** Why the last describe failed, while an object still waits for one; null otherwise. */
  fieldsError: string | null;
  /** Ask again for the objects not described yet. */
  onRetryFields: () => void;
  /** Per-object field configurations: where the relations find their lookups. */
  fieldConfigs: ObjectFieldConfig[];
  /** Volume configuration per object: how many parents a relation counts on. */
  volumes: SeedVolumes;
  /** What the org runs as the records are created, read before the run; absent, nothing is said. */
  automation?: SeedAutomationState;
  /** The org the run writes to, as the panel names it. */
  orgName?: string;
  /** The org the run writes to, by its id in this machine's registry. */
  orgId?: string;
  /** The records the run creates, by object. */
  records?: Readonly<Record<string, number>>;
  /** Whether the run mutes the org's automation, and the box's toggle, beside what it runs. */
  mute?: { checked: boolean; onChange: (mute: boolean) => void };
  /** Whether the run takes a checkpoint first, and the box's toggle; absent, no box. */
  checkpoint?: { checked: boolean; onChange: (first: boolean) => void };
  /**
   * The objects the run writes, with the rules that may set an address or a
   * number, whether it keeps those, and the box's toggle; absent, no box.
   */
  contactPoints?: {
    objects: readonly ContactPointsObject[];
    checked: boolean;
    onChange: (keep: boolean) => void;
  };
  /** What became of the checkpoint the last run took first, when its error says. */
  stoppedCheckpoint?: RunCheckpointInfo;
  /**
   * The counts that fit, as the refusal of the last run for the storage or
   * the API requests the org has left carried them, and what seeds them;
   * absent, or no proposal, nothing is shown.
   */
  fit?: { proposal: SeedFitProposal | null; onSeed: () => void };
}

/**
 * Step 3 (Options) of the Seed wizard: how the run writes — the locale, the
 * org's automation, Checkpoint first — plus the adaptive banner when Fields
 * was auto-skipped. Nothing runs here: named Execute, the step drew the run's
 * progress bar at 0 % under its options, and the run went from the next step.
 * Its progress is drawn there, on Run.
 *
 * The banner says what the run's rules are: the default rule of each field,
 * read from the org, and the persona's patterns when one was picked. It used
 * to name a persona whether or not one was picked, above a run that carried
 * no rule at all. Until every object is described it says the run waits for
 * that instead, and the wizard does not move on. With Configure skipped, the
 * relations and the record types are set here: they were only reachable
 * through Customize.
 */
export const SeedExecuteStep: React.FC<SeedExecuteStepProps> = ({
  isRunning,
  configSkipped,
  onCustomize,
  fieldsReady,
  fieldsError,
  onRetryFields,
  fieldConfigs,
  volumes,
  automation,
  orgName = '',
  orgId,
  records = {},
  mute,
  checkpoint,
  contactPoints,
  stoppedCheckpoint,
  fit,
}) => {
  const { t, i18n } = useTranslation();
  const persona = useSeedWizardStore((s) => s.selectedPersona);
  const locale = useSeedWizardStore((s) => s.locale);
  const setLocale = useSeedWizardStore((s) => s.setLocale);

  /*
   * Retry stays where it is while the fields are read again, saying so: it
   * went as it was pressed, the failure it answered cleared, and the keyboard
   * with it. The read it asked for ends with the fields, or with a new failure.
   */
  const [retry, setRetry] = useState<'asked' | 'reading' | null>(null);
  const inFlight = !fieldsReady && fieldsError === null;
  if (retry === 'asked' && inFlight) setRetry('reading');
  if ((retry === 'reading' && !inFlight) || (retry === 'asked' && fieldsReady)) setRetry(null);
  const fieldsReading = retry !== null && inFlight;
  const fieldsFailure = useHeldFailure(fieldsError, fieldsReading);
  const retryFields = (): void => {
    setRetry('asked');
    onRetryFields();
  };

  let fieldsLine: string;
  if (!fieldsReady) {
    fieldsLine = fieldsError
      ? t('seed.adaptive.fieldsFailed', { error: fieldsError })
      : t('seed.adaptive.readingFields');
  } else {
    fieldsLine = persona
      ? t('seed.adaptive.usingPersona', { persona: personaName(persona, t, i18n) })
      : t('seed.adaptive.usingDefaults');
  }

  return (
    <div data-testid="seed-step-execute-content">
      <div className="flex items-center gap-1.5">
        <InfoTooltip id="seed.stepHelp.execute" content={t('seed.stepHelp.execute')} />
      </div>

      {/* A run goes from the wizard's last step, and is refused there: back on
          this step, the counts that fit stay offered until the run changes. */}
      {fit?.proposal && !isRunning && (
        <div className="mb-2">
          <SeedFitProposalCard proposal={fit.proposal} org={orgName} onSeed={fit.onSeed} />
        </div>
      )}

      {/* The same: what became of the checkpoint a stopped run took first. */}
      {!isRunning && (
        <RewindBeforeRun
          checkpoint={stoppedCheckpoint}
          orgId={orgId}
          beside="run"
          compact
          className="mb-2"
          testId="seed-execute-error-checkpoint"
        />
      )}

      {/* Adaptive: what the run's rules are when configure was skipped, and
          what it waits for while an object is not described yet */}
      {(configSkipped || !fieldsReady) && (
        <div
          className="flex items-center gap-2 p-2 rounded-sm text-xs bg-surface-2 text-(--sf-text-secondary) mb-2"
          data-testid="adaptive-defaults-banner"
        >
          <span role="status" data-testid="seed-fields-status">
            {fieldsLine}
          </span>
          {!fieldsReady && fieldsFailure !== null && (
            // Not dimmed while it reads: the status beside it says so, and a
            // dimmed link falls under the contrast a word needs.
            <button
              type="button"
              className={cn(
                'text-(--sf-text-link)',
                fieldsReading ? 'cursor-not-allowed' : 'hover:underline',
              )}
              aria-disabled={fieldsReading || undefined}
              onClick={fieldsReading ? undefined : retryFields}
              ref={keyboardGoesOn}
              data-testid="seed-fields-retry"
            >
              {t('common.retry')}
            </button>
          )}
          {configSkipped && (
            <button
              className="text-(--sf-text-link) hover:underline"
              onClick={onCustomize}
              data-testid="adaptive-customize-link"
            >
              {t('seed.adaptive.customizeLink')}
            </button>
          )}
        </div>
      )}

      {configSkipped && !isRunning && (
        <div className="flex flex-col gap-1 mb-2" data-testid="seed-execute-relations">
          <span className="text-xs font-medium text-(--sf-text-primary)">
            {t('seed.configureRelations')}
          </span>
          <SeedRelationsEditor fieldConfigs={fieldConfigs} volumes={volumes} />
        </div>
      )}

      {/* With Configure skipped, the record types are chosen here too. */}
      {configSkipped && !isRunning && (
        <div className="mb-2">
          <SeedRecordTypePicker fieldConfigs={fieldConfigs} />
        </div>
      )}

      {/* The locale the run draws in, the org's own unless another is chosen. */}
      {!isRunning && (
        <div className="mb-2 max-w-xs">
          <SeedLocalePicker value={locale} onChange={setLocale} testId="seed-locale" />
        </div>
      )}

      {/* What the org runs as these records are created, and the emails they
          make it send, before the run: past what it has left, it waits. */}
      {automation && !isRunning && (
        <div className="mb-2">
          <SeedAutomationNotice
            automation={automation}
            orgName={orgName}
            records={records}
            {...(mute ? { mute } : {})}
          />
        </div>
      )}

      {/* The org's rules that may refuse the emails and numbers it writes. */}
      {automation && contactPoints && !isRunning && (
        <div className="mb-2">
          <SeedContactPointRulesNotice
            automation={automation}
            orgName={orgName}
            written={writtenBy(
              contactPoints.objects,
              contactPoints.checked,
              automation.preview?.contactPointFields,
            )}
            muted={mute?.checked === true}
          />
        </div>
      )}

      {/* The addresses and numbers a fixed value or a sequence sets, and the
          choice to keep them. */}
      {contactPoints && !isRunning && (
        <div className="mb-2">
          <TemplateContactPointsOption {...contactPoints} testId="seed-keep-contact-points" />
        </div>
      )}

      {/* The run's question says its cost, before anything is taken. */}
      {checkpoint && !isRunning && (
        <div className="mb-2">
          <CheckpointFirstOption
            checked={checkpoint.checked}
            onChange={checkpoint.onChange}
            orgId={orgId}
            costSaid="question"
            testId="seed-checkpoint-first"
          />
        </div>
      )}
    </div>
  );
};
