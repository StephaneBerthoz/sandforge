import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type {
  ForgeAdminChange,
  ForgeAdminChangeGroup,
  ForgeConfig,
  ForgeGap,
  ForgeGapDecisionKind,
  ForgeGapKind,
  ForgeGapSeverity,
  ForgeGapSource,
  MutedAutomationAlsoLifted,
} from '@sandforge/shared';
import {
  FORGE_GAP_DETAIL_VALUES,
  adminChangesOf,
  forgeGapDetailShown,
  gapAssignments,
  gapLiftedBy,
  isForgeGapDetailValue,
} from '@sandforge/shared';
import { AdminCopy } from '../../components/ui/AdminCopy';
import { Button } from '../../components/ui/Button';
import { cn } from '../../theme';
import { useForgeStore } from '../../stores/useForgeStore';
import type { ForgeGapChoice, ForgeKeptDecision } from '../../utils/forgeGapDecisions';
import {
  aboutAValue,
  allowedValues,
  choiceOf,
  decisionOf,
  decisionsAnsweringNoGap,
  gapsToShow,
  isValueKind,
  objectsLeftOut,
  keptDecisionKey,
  offeredDecisions,
  targetRecordTypes,
  undecidedBlockingGaps,
} from '../../utils/forgeGapDecisions';
import { BypassAssistant, type BypassTarget } from './BypassAssistant';
import { ForgeSaveTemplate } from './ForgeSaveTemplate';
import { formatNumber, uiLocale } from '../../utils/formatters';

/** The reads of the gaps, in the order the tab names them. */
const SOURCES: readonly ForgeGapSource[] = ['metadata', 'simulation', 'rehearsal'];

/** The severities, the gravest first, as the tab groups the gaps. */
const SEVERITIES: readonly ForgeGapSeverity[] = ['blocking', 'warning', 'info'];

/** How each severity's heading is marked. */
const SEVERITY_STYLES: Readonly<Record<ForgeGapSeverity, string>> = {
  blocking: 'bg-status-error/10 text-status-error',
  warning: 'bg-status-warning/10 text-status-warning',
  info: 'bg-status-info/10 text-status-info',
};

/**
 * Detail entries said under another's label: the same thing, as two reads
 * name it.
 */
const DETAIL_LABEL_OF: Readonly<Record<string, string>> = {
  allowed: 'allowedValues',
  mapTo: 'targetRecordTypes',
};

/**
 * The label of a detail entry, or the entry's own name for one no read gives
 * (`FORGE_GAP_DETAIL_KEYS`). Left out of the detail, in a part of their own
 * (`apart`): the permission sets that would keep a validation rule quiet,
 * with the command that assigns one; and the other record types a package's
 * record type shares its name with (`sameDeveloperName`), which the tab reads
 * a decision back by. A yes or no is a sentence of its own (`sentence`).
 */
function detailLabel(t: TFunction, key: string): string {
  return forgeGapDetailShown(key) === undefined
    ? key
    : t(`forgeRun.gaps.detail.${DETAIL_LABEL_OF[key] ?? key}`);
}

/** The select value that maps a record type to the object's default: no DeveloperName is. */
const DEFAULT_RECORD_TYPE = '*';

/**
 * How many gaps that will refuse rows no decision answers yet: the Gaps tab's
 * badge.
 */
export function useUndecidedBlockingGaps(): number {
  return useForgeStore((s) => undecidedBlockingGaps(s.gaps, s.config, s.graph));
}

/** What a gap's `value` is, as the tab says it. */
function valueLabel(t: TFunction, gap: ForgeGap): string | null {
  if (gap.value === undefined) return null;
  if (isValueKind(gap.kind)) return t('forgeRun.gaps.value', { value: gap.value });
  switch (gap.kind) {
    case 'rehearsal_refusal':
    case 'rehearsal_update_refusal':
      return t('forgeRun.gaps.statusCode', { code: gap.value });
    case 'validation_rule':
    case 'duplicate_rule':
      return t('forgeRun.gaps.rule', { name: gap.value });
    case 'record_type_unmapped':
    case 'record_type_unavailable':
      return t('forgeRun.gaps.sourceRecordType', { name: gap.value });
    default:
      return t('forgeRun.gaps.value', { value: gap.value });
  }
}

/** A detail entry's value, as text: a word of the code's own in the reader's words. */
function detailText(
  t: TFunction,
  key: string,
  value: string | number | boolean | string[],
): string {
  if (key === 'type') {
    const type = FORGE_GAP_DETAIL_VALUES.type.find((name) => name === value);
    if (type) return t(`common.fieldType.${type}`);
  } else if (isForgeGapDetailValue(key, value)) {
    return t(`forgeRun.gaps.detailValue.${key}.${value}`);
  }
  if (typeof value === 'number') return formatNumber(value);
  return Array.isArray(value) ? value.join(', ') : String(value);
}

/** A chosen decision, as the tab says it. */
function choiceLabel(t: TFunction, gap: ForgeGap, choice: ForgeGapChoice): string {
  switch (choice.kind) {
    case 'map_value':
      return t('forgeRun.gaps.chosen.mapValue', { to: choice.to });
    case 'leave_empty':
      return t(
        aboutAValue(gap)
          ? 'forgeRun.gaps.chosen.leaveEmptyValue'
          : 'forgeRun.gaps.chosen.leaveEmptyField',
      );
    case 'set_default':
      return t('forgeRun.gaps.chosen.setDefault', { value: String(choice.value) });
    case 'truncate':
      return t('forgeRun.gaps.chosen.truncate');
    case 'map_record_type':
      return choice.to === null
        ? t('forgeRun.gaps.chosen.mapRecordTypeDefault')
        : t('forgeRun.gaps.chosen.mapRecordType', { to: choice.to });
    case 'exclude_object':
      return t('forgeRun.gaps.chosen.excludeObject', { object: gap.objectApiName });
    case 'skip_rows':
      return t('forgeRun.gaps.chosen.skipRows');
    case 'ignore':
      return t('forgeRun.gaps.chosen.ignore');
  }
}

/** A gap named by its id alone, as a decision kept by it says it: `kind · object · field · value`. */
function gapIdLabel(t: TFunction, gapId: string): string {
  // An id is `kind|object|field|record type|value` (`forgeGapId`).
  const [kind = '', ...rest] = gapId.split('|');
  const named = i18nKindKnown(kind) ? t(`forgeRun.gaps.kind.${kind}`) : kind;
  return [named, ...rest.filter((part) => part !== '')].join(' · ');
}

/** A decision a config holds, as the list of those no gap names says it. */
function keptLabel(t: TFunction, kept: ForgeKeptDecision): string {
  switch (kept.kind) {
    case 'picklist': {
      const { object, field, recordType, from, to } = kept.entry;
      const scope = recordType ? t('forgeRun.gaps.kept.scope', { name: recordType }) : '';
      return to === null
        ? t('forgeRun.gaps.kept.picklistEmpty', { object, field, scope, from })
        : t('forgeRun.gaps.kept.picklist', { object, field, scope, from, to });
    }
    case 'record_type': {
      const { object, from, to } = kept.entry;
      return to === null
        ? t('forgeRun.gaps.kept.recordTypeDefault', { object, from })
        : t('forgeRun.gaps.kept.recordType', { object, from, to });
    }
    case 'default':
      return t('forgeRun.gaps.kept.default', { ...kept.entry, value: String(kept.entry.value) });
    case 'truncate':
      return t('forgeRun.gaps.kept.truncate', { ...kept.entry });
    case 'field_excluded':
      return t('forgeRun.gaps.kept.fieldExcluded', { ...kept.entry });
    case 'object_excluded':
      return t('forgeRun.gaps.kept.objectExcluded', { object: kept.object });
    case 'skipped_rows':
      return t('forgeRun.gaps.kept.skippedRows', { gap: gapIdLabel(t, kept.entry.gapId) });
    case 'ignored':
      return t('forgeRun.gaps.kept.ignored', { gap: gapIdLabel(t, kept.gapId) });
  }
}

/** Every kind of gap the shared contract names. */
const KINDS: ReadonlySet<string> = new Set<ForgeGapKind>([
  'picklist_value_refused',
  'dependent_value_invalid',
  'picklist_value_absent',
  'required_field_missing',
  'value_too_long',
  'number_out_of_range',
  'record_type_unmapped',
  'record_type_unavailable',
  'currency_inactive',
  'unique_value_collision',
  'lookup_filter',
  'validation_rule',
  'duplicate_rule',
  'api_budget',
  'object_not_createable',
  'object_platform_only',
  'object_setup_only',
  'object_feature_off',
  'object_through_parent',
  'rehearsal_refusal',
  'rehearsal_update_refusal',
  'private_contact',
]);

/** Whether `kind` is one the catalogue names. */
function i18nKindKnown(kind: string): kind is ForgeGapKind {
  return KINDS.has(kind);
}

/** One change to the target's metadata, as the list for its admin says it. */
function adminStep(t: TFunction, change: ForgeAdminChange, recordType: string | undefined): string {
  const named = {
    object: change.objectApiName,
    field: change.field ?? '',
    value: change.value ?? '',
    recordType: recordType ?? '',
    controllingField: change.controllingField ?? '',
    length: change.length ?? 0,
  };
  switch (change.change) {
    case 'add_picklist_value':
      return recordType
        ? t('forgeRun.gaps.admin.step.addPicklistValueForRecordType', named)
        : t('forgeRun.gaps.admin.step.addPicklistValue', named);
    case 'select_picklist_value':
      return t('forgeRun.gaps.admin.step.selectPicklistValue', named);
    case 'allow_dependent_value':
      return t('forgeRun.gaps.admin.step.allowDependentValue', named);
    case 'make_field_optional':
      return t('forgeRun.gaps.admin.step.makeFieldOptional', named);
    case 'lengthen_field':
      // A read that did not measure the longest value says to lengthen it alone.
      return change.length !== undefined
        ? t('forgeRun.gaps.admin.step.lengthenField', named)
        : t('forgeRun.gaps.admin.step.lengthenFieldLonger', named);
    case 'widen_number':
      return t('forgeRun.gaps.admin.step.widenNumber', named);
    case 'create_record_type':
      return t('forgeRun.gaps.admin.step.createRecordType', named);
    case 'install_package':
      return t('forgeRun.gaps.admin.step.installPackage', {
        ...named,
        namespace: change.namespace ?? '',
      });
    case 'open_record_type':
      return t('forgeRun.gaps.admin.step.openRecordType', named);
    case 'activate_currency':
      return t('forgeRun.gaps.admin.step.activateCurrency', named);
    case 'loosen_lookup_filter':
      return t('forgeRun.gaps.admin.step.loosenLookupFilter', named);
    case 'deactivate_validation_rule':
      return t('forgeRun.gaps.admin.step.deactivateValidationRule', named);
    case 'deactivate_duplicate_rule':
      return t('forgeRun.gaps.admin.step.deactivateDuplicateRule', named);
    case 'grant_create':
      return t('forgeRun.gaps.admin.step.grantCreate', named);
    case 'grant_edit':
      return t('forgeRun.gaps.admin.step.grantEdit', named);
    case 'enable_feature':
      return t('forgeRun.gaps.admin.step.enableFeature', named);
  }
}

/**
 * The list for the target's admin, as it is copied: a heading, then each
 * object — and record type — with the changes to make there, each with the
 * rows it touches when a read counted them.
 */
function adminListText(t: TFunction, groups: readonly ForgeAdminChangeGroup[]): string {
  const lines = [t('forgeRun.gaps.admin.heading')];
  for (const { objectApiName, recordType, changes } of groups) {
    lines.push(
      '',
      recordType
        ? t('forgeRun.gaps.admin.objectRecordType', { object: objectApiName, name: recordType })
        : objectApiName,
    );
    for (const change of changes) {
      const rows = change.rows > 0 ? ` (${t('forgeRun.gaps.rows', { count: change.rows })})` : '';
      lines.push(`- ${adminStep(t, change, recordType)}${rows}`);
    }
  }
  return lines.join('\n');
}

/**
 * What the target's metadata would need for the rows to go in as they are,
 * from the gaps the tab lists — a picklist value to add to a record type, a
 * rule to turn off — for whoever administers the target, with a button that
 * copies it. Shown, never made: the run changes nothing of the target's
 * metadata, and the user is seldom the one who may. Nothing when no gap asks
 * a change of it.
 *
 * A validation rule the mute ticked lifts (`lifted`) is left out, as a gap
 * that refuses nothing is: its rows go in whole with nothing changed in the
 * target. Ticked, the tab said the rule lifted while the list under it still
 * said to turn it off.
 */
const AdminChanges: React.FC<{
  gaps: readonly ForgeGap[];
  lifted: readonly MutedAutomationAlsoLifted[] | undefined;
}> = ({ gaps, lifted }) => {
  const { t } = useTranslation();
  const groups = useMemo(
    () => adminChangesOf(gaps.filter((gap) => !gapLiftedBy(gap, lifted))),
    [gaps, lifted],
  );
  const text = useMemo(() => adminListText(t, groups), [t, groups]);
  if (groups.length === 0) return null;
  const count = groups.reduce((sum, group) => sum + group.changes.length, 0);
  // One line until asked for, its copy at hand: a heading, a paragraph, the
  // disclosure and the button took four lines under a single gap, and pushed
  // Plan to Automation off a 1280 by 800 panel. What it is and the list fold
  // together; opened, they take the whole width under the line.
  return (
    <section
      data-testid="gaps-admin"
      aria-labelledby="gaps-admin-title"
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
    >
      <details data-testid="gaps-admin-list" className="min-w-0 open:basis-full">
        <summary className="cursor-pointer text-text-primary">
          <h3 id="gaps-admin-title" className="inline font-semibold">
            {t('forgeRun.gaps.admin.title')}
          </h3>{' '}
          <span className="text-text-secondary">{t('forgeRun.gaps.admin.show', { count })}</span>
        </summary>
        <div className="mt-1 flex flex-col gap-1">
          <p className="text-text-secondary">{t('forgeRun.gaps.admin.hint')}</p>
          <pre
            data-testid="gaps-admin-text"
            className="whitespace-pre-wrap break-words rounded-sm bg-surface-1 p-1.5 font-mono text-text-primary"
          >
            {text}
          </pre>
        </div>
      </details>
      <AdminCopy text={text} testId="gaps-admin-copy" statusTestId="gaps-admin-copied" />
    </section>
  );
};

/** Props of {@link GapItem}. */
interface GapItemProps {
  gap: ForgeGap;
  /** Every gap the tab shows: a decision kept for one of them answers no other. */
  shown: readonly ForgeGap[];
  config: ForgeConfig | null;
  decide: (gap: ForgeGap, choice: ForgeGapChoice | null) => void;
  /** The target org and the user the run writes as, whom a bypass's command names. */
  target?: BypassTarget;
  /** Read the target's gaps again, once a bypass's command has run. */
  onReadAgain?: () => void;
  /** The read asked for with {@link onReadAgain} is on its way. */
  readingAgain: boolean;
  /** What of the mute ticked for the run lifts this validation rule, if it does. */
  lifted?: MutedAutomationAlsoLifted;
}

/**
 * One gap: what it is and where it was found, what would keep a validation
 * rule quiet for the user the run writes as — or that the mute ticked lifts
 * it, as the clone's lines say it —, then the decisions it offers, or the one
 * taken and the way to take it back.
 */
const GapItem: React.FC<GapItemProps> = ({
  gap,
  shown,
  config,
  decide,
  target,
  onReadAgain,
  readingAgain,
  lifted,
}) => {
  const { t } = useTranslation();
  const id = useId();
  const kept = decisionOf(config, gap, shown);
  const chosen = kept ? choiceOf(kept) : null;
  const offered = offeredDecisions(gap);
  const [defaultValue, setDefaultValue] = useState('');
  const undoRef = useRef<HTMLButtonElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  /** Where the focus goes once the decision taken here shows: the controls it took away are gone. */
  const focusNext = useRef<'undo' | 'controls' | null>(null);
  const chosenKey = kept ? keptDecisionKey(kept) : '';

  useEffect(() => {
    const target = focusNext.current;
    focusNext.current = null;
    if (target === 'undo') undoRef.current?.focus();
    if (target === 'controls') controlsRef.current?.focus();
  }, [chosenKey]);

  const choose = (choice: ForgeGapChoice | null): void => {
    focusNext.current = choice ? 'undo' : 'controls';
    decide(gap, choice);
  };

  const subject = [
    gap.field ? `${gap.objectApiName}.${gap.field}` : gap.objectApiName,
    gap.recordType ? t('forgeRun.gaps.recordType', { name: gap.recordType }) : null,
    valueLabel(t, gap),
  ].filter((part): part is string => part !== null);

  const entries = Object.entries(gap.detail ?? {});
  const said = (key: string, value: unknown): boolean =>
    forgeGapDetailShown(key) === 'sentence' && typeof value === 'boolean';
  // A list a refusal left empty — the fields of one that named none — says nothing.
  const details = entries.filter(
    ([key, value]) =>
      forgeGapDetailShown(key) !== 'apart' &&
      !said(key, value) &&
      !(Array.isArray(value) && value.length === 0),
  );
  // The sentence of the forms tried first ends on the row written without the field.
  const sentences = entries.filter(
    ([key, value]) =>
      said(key, value) &&
      !(key === 'writtenWithoutTheField' && gap.detail?.otherFormsFirst === true),
  );
  const assignments = gapAssignments(gap);
  const allowed = allowedValues(gap);
  const recordTypes = targetRecordTypes(gap);
  const decidedText = chosen ? choiceLabel(t, gap, chosen) : '';

  return (
    <li
      data-testid={`gap-${gap.id}`}
      className="flex flex-col gap-1 rounded-sm border border-subtle bg-surface-2 px-2 py-1.5 text-xs"
    >
      {/* What it is, what it is about and which read found it on one line,
          the rows it refuses at its end, and its decisions on the next: a
          line each, and a label over each field of a decision, a single gap
          took six lines of the row. Narrow, the line wraps. */}
      <div className="flex items-baseline justify-between gap-2">
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
          <span className="font-medium text-text-primary">
            {t(`forgeRun.gaps.kind.${gap.kind}`)}
          </span>
          <span data-testid="gap-subject" className="text-text-primary">
            {subject.join(' · ')}
          </span>
          <span data-testid="gap-source" className="text-text-secondary">
            {t(`forgeRun.gaps.source.${gap.source}`)}
          </span>
        </p>
        {gap.rows > 0 && (
          <span data-testid="gap-rows" className="shrink-0 text-text-secondary">
            {t('forgeRun.gaps.rows', { count: gap.rows })}
          </span>
        )}
      </div>
      {/* What the read says of the gap, under the names it gives: the tab
          names in its own words the entries it knows. */}
      {details.length > 0 && (
        <dl
          data-testid="gap-detail"
          className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-text-secondary"
        >
          {details.map(([key, value]) => (
            <React.Fragment key={key}>
              <dt>{detailLabel(t, key)}</dt>
              <dd className="text-text-primary">{detailText(t, key, value)}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}
      {/* A yes or no, said as a sentence: `notLinked true` reached the
          reader as the code wrote it. */}
      {sentences.map(([key, value]) => (
        <p key={key} data-testid="gap-detail-sentence" className="text-text-secondary">
          {t(`forgeRun.gaps.detailSentence.${key}.${String(value)}`)}
        </p>
      ))}
      {/* A rule a custom permission keeps quiet: the permission set that
          would give it to the user the run writes as, and the command,
          shown and never run. Named without what held it, the bypass was
          left for the user to look up in Setup. Read again once the command
          has run, the rule shows as kept quiet: the tab showed what Review
          read as it opened until Review was opened again. A rule the mute
          lifts needs no command, the mute assigning the set for the run, and
          its rows go in whole, never again without its field. */}
      {lifted ? (
        <p data-testid="gap-lifted" className="text-text-primary">
          {t('forgeRun.gaps.lifted', {
            permission: lifted.permission,
            set: lifted.permissionSet,
          })}
        </p>
      ) : (
        <BypassAssistant
          assignments={assignments}
          {...(target ? { target } : {})}
          {...(onReadAgain ? { onReadAgain, readingAgain } : {})}
        />
      )}
      {chosen ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p data-testid="gap-decided" className="font-medium text-text-primary">
            {t('forgeRun.gaps.decided', { decision: decidedText })}
          </p>
          <Button
            ref={undoRef}
            variant="ghost"
            size="sm"
            data-testid="gap-undo"
            aria-label={t('forgeRun.gaps.undoLabel', { decision: decidedText })}
            onClick={() => choose(null)}
          >
            {t('forgeRun.gaps.undo')}
          </Button>
        </div>
      ) : (
        <>
          {gap.defaultDecision && !lifted && (
            <p data-testid="gap-default" className="text-text-secondary">
              {t('forgeRun.gaps.byDefault', {
                decision: t(`forgeRun.gaps.decision.${gap.defaultDecision}`),
              })}
            </p>
          )}
          {offered.length > 0 && (
            <div
              ref={controlsRef}
              role="group"
              tabIndex={-1}
              aria-label={t('forgeRun.gaps.decisionsLabel')}
              data-testid="gap-decisions"
              className="flex flex-wrap items-center gap-2 outline-hidden"
            >
              {offered.map((kind) => (
                <DecisionControl
                  key={kind}
                  kind={kind}
                  gap={gap}
                  idPrefix={id}
                  allowed={allowed}
                  recordTypes={recordTypes}
                  defaultValue={defaultValue}
                  setDefaultValue={setDefaultValue}
                  choose={choose}
                />
              ))}
            </div>
          )}
        </>
      )}
    </li>
  );
};

/** Props of {@link DecisionControl}. */
interface DecisionControlProps {
  kind: ForgeGapDecisionKind;
  gap: ForgeGap;
  idPrefix: string;
  allowed: string[];
  recordTypes: string[];
  defaultValue: string;
  setDefaultValue: (value: string) => void;
  choose: (choice: ForgeGapChoice) => void;
}

/** The control of one decision: a button, or a list to pick from, taken in one step. */
const DecisionControl: React.FC<DecisionControlProps> = ({
  kind,
  gap,
  idPrefix,
  allowed,
  recordTypes,
  defaultValue,
  setDefaultValue,
  choose,
}) => {
  const { t } = useTranslation();
  const selectClass = cn(
    'min-w-0 rounded-sm px-2 py-1 text-xs',
    'bg-(--sf-bg-input) text-(--sf-text-input) border border-(--sf-border-input)',
  );
  /** A label beside its field, on the line of the other decisions, wrapping under it when narrow. */
  const fieldClass = 'flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5';
  switch (kind) {
    case 'map_value':
      return (
        <div className={fieldClass}>
          <label htmlFor={`${idPrefix}-map`} className="text-text-secondary">
            {t('forgeRun.gaps.mapValueLabel')}
          </label>
          <select
            id={`${idPrefix}-map`}
            data-testid="gap-map-value"
            value=""
            onChange={(e) => {
              if (e.target.value) choose({ kind: 'map_value', to: e.target.value });
            }}
            className={selectClass}
          >
            <option value="">{t('forgeRun.gaps.mapValuePlaceholder')}</option>
            {allowed.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>
      );
    case 'map_record_type':
      return (
        <div className={fieldClass}>
          <label htmlFor={`${idPrefix}-rt`} className="text-text-secondary">
            {t('forgeRun.gaps.recordTypeLabel')}
          </label>
          <select
            id={`${idPrefix}-rt`}
            data-testid="gap-map-record-type"
            value=""
            onChange={(e) => {
              const value = e.target.value;
              if (value === '') return;
              choose({ kind: 'map_record_type', to: value === DEFAULT_RECORD_TYPE ? null : value });
            }}
            className={selectClass}
          >
            <option value="">{t('forgeRun.gaps.recordTypePlaceholder')}</option>
            <option value={DEFAULT_RECORD_TYPE}>{t('forgeRun.gaps.recordTypeDefault')}</option>
            {recordTypes.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
      );
    case 'set_default':
      return (
        <form
          className="flex min-w-0 flex-wrap items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (defaultValue.trim() !== '') choose({ kind: 'set_default', value: defaultValue });
          }}
        >
          <div className={fieldClass}>
            <label htmlFor={`${idPrefix}-default`} className="text-text-secondary">
              {t('forgeRun.gaps.defaultLabel')}
            </label>
            <input
              id={`${idPrefix}-default`}
              data-testid="gap-default-value"
              type="text"
              maxLength={1000}
              value={defaultValue}
              onChange={(e) => setDefaultValue(e.target.value)}
              className={selectClass}
            />
          </div>
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            data-testid="gap-set-default"
            disabled={defaultValue.trim() === ''}
          >
            {t('forgeRun.gaps.defaultSet')}
          </Button>
        </form>
      );
    case 'leave_empty':
      return (
        <Button
          variant="secondary"
          size="sm"
          data-testid="gap-leave-empty"
          onClick={() => choose({ kind: 'leave_empty' })}
        >
          {t(aboutAValue(gap) ? 'forgeRun.gaps.leaveEmptyValue' : 'forgeRun.gaps.leaveEmptyField')}
        </Button>
      );
    case 'truncate':
      return (
        <Button
          variant="secondary"
          size="sm"
          data-testid="gap-truncate"
          onClick={() => choose({ kind: 'truncate' })}
        >
          {t('forgeRun.gaps.truncate')}
        </Button>
      );
    case 'exclude_object':
      return (
        <Button
          variant="secondary"
          size="sm"
          data-testid="gap-exclude-object"
          onClick={() => choose({ kind: 'exclude_object' })}
        >
          {t('forgeRun.gaps.excludeObject', { object: gap.objectApiName })}
        </Button>
      );
    case 'ignore':
      return (
        <Button
          variant="ghost"
          size="sm"
          data-testid="gap-ignore"
          onClick={() => choose({ kind: 'ignore' })}
        >
          {t('forgeRun.gaps.ignore')}
        </Button>
      );
    case 'skip_rows':
      return (
        <Button
          variant="secondary"
          size="sm"
          data-testid="gap-skip-rows"
          onClick={() => choose({ kind: 'skip_rows' })}
        >
          {t('forgeRun.gaps.skipRows')}
        </Button>
      );
  }
};

/**
 * Review's Gaps tab: what the target holds against the rows the run is about
 * to write, as its metadata, a simulation and a rehearsal found it, grouped by
 * how grave it is and by object, each gap with the decisions it offers.
 *
 * A decision is written into the run's config as it is taken, and read back
 * from it: the run Execute, Retry and Clone directly send carries it, a
 * template saved from here or from the results keeps it, and one brought back
 * shows as taken. The decisions the config holds that answer no gap shown are
 * listed below the gaps, where they can be taken back: the run applies them.
 * An object left out is one of them: its gaps refuse nothing, and go.
 *
 * @param target - The target org and the user the run writes as, whom the
 *   command that assigns a validation rule's bypass names; without them the
 *   permission set is named and no command is shown.
 * @param onReadAgain - Read the target's gaps again, as it stands now: the
 *   gaps read stay shown until the answer lands. Without it, nothing offers to.
 * @param readingAgain - A read of the gaps is on its way.
 * @param lifted - What the mute ticked for the run lifts beside what it
 *   silences (`MutePlan.alsoLifts`); absent while it is not ticked. A
 *   validation rule it lifts refuses nothing, as one whose bypass the user
 *   holds, is said lifted in the clone's words, and asks nothing of the
 *   target's admin: the tab said the rule might refuse the contacts the mute
 *   let in whole.
 */
export const ReviewGapsTab: React.FC<{
  target?: BypassTarget;
  onReadAgain?: () => void;
  readingAgain?: boolean;
  lifted?: readonly MutedAutomationAlsoLifted[];
}> = ({ target, onReadAgain, readingAgain = false, lifted }) => {
  const { t, i18n } = useTranslation();
  const gaps = useForgeStore((s) => s.gaps);
  const gapReads = useForgeStore((s) => s.gapReads);
  const config = useForgeStore((s) => s.config);
  const graph = useForgeStore((s) => s.graph);
  const decideGap = useForgeStore((s) => s.decideGap);
  const undoDecision = useForgeStore((s) => s.undoDecision);

  const shown = useMemo(
    () => gapsToShow(gaps, objectsLeftOut(config, graph)),
    [gaps, config, graph],
  );
  const read = SOURCES.filter((source) => gapReads[source] !== undefined);
  const unread = SOURCES.flatMap((source) =>
    (gapReads[source] ?? []).map((part) => ({ source, ...part })),
  );
  /**
   * A part a read could not read, in the words the line of Review's read
   * gives it: they open that line, and stand within a sentence here.
   */
  const partLabel = (part: string): string => {
    const key = `forgeRun.review.gapsRead.part.${part}`;
    if (!i18n.exists(key)) return part;
    const label = t(key);
    return label.charAt(0).toLocaleLowerCase(uiLocale()) + label.slice(1);
  };
  const answeringNoGap = useMemo(() => decisionsAnsweringNoGap(config, shown), [config, shown]);

  // Leaving an object out takes its gaps off the tab, the control that did it
  // with them: the focus goes to the list where it can be taken back.
  const keptTitleRef = useRef<HTMLHeadingElement>(null);
  const focusKept = useRef(false);
  const decide = useCallback(
    (gap: ForgeGap, choice: ForgeGapChoice | null) => {
      focusKept.current = choice?.kind === 'exclude_object';
      decideGap(gap, choice);
    },
    [decideGap],
  );
  useEffect(() => {
    if (!focusKept.current) return;
    focusKept.current = false;
    keptTitleRef.current?.focus();
  });

  /** A gap's severity for this run: a rule the mute lifts refuses nothing. */
  const severityOf = (gap: ForgeGap): ForgeGapSeverity =>
    gapLiftedBy(gap, lifted) ? 'info' : gap.severity;

  /** The gravest severity a gap shown has: its group is open, the others fold under their heading. */
  const gravest = SEVERITIES.find((severity) => shown.some((gap) => severityOf(gap) === severity));

  /*
   * The gaps and their decisions first, then what they leave: what the reads
   * could not see, the decisions no gap names, and the list for the target's
   * admin and the template on one line. Opened on a single gap, the row was
   * 420 pixels high and held Plan to Automation under the fold of a 1280 by
   * 800 panel. Which reads were made is said when they found nothing: a gap
   * shown says which read found it.
   */
  return (
    <div data-testid="review-gaps-tab" className="flex flex-col gap-2 text-xs">
      {shown.length === 0 && read.length === 0 && (
        <p data-testid="gaps-not-read" className="text-text-secondary">
          {t('forgeRun.gaps.notRead')}
        </p>
      )}
      {shown.length === 0 && read.length > 0 && (
        <>
          <p data-testid="gaps-read" className="text-text-secondary">
            {t('forgeRun.gaps.readBy', {
              sources: read.map((source) => t(`forgeRun.gaps.readName.${source}`)).join(', '),
            })}
          </p>
          <p data-testid="gaps-none" className="text-text-primary">
            {t('forgeRun.gaps.none')}
          </p>
        </>
      )}
      {SEVERITIES.map((severity) => {
        const ofSeverity = shown.filter((gap) => severityOf(gap) === severity);
        if (ofSeverity.length === 0) return null;
        const objects = [...new Set(ofSeverity.map((gap) => gap.objectApiName))];
        const number = formatNumber(ofSeverity.length);
        // The row's own line counts those left to decide: 1 there, 2 here,
        // unless the heading says how many of its own are decided.
        const decided =
          severity === 'blocking'
            ? ofSeverity.filter((gap) => decisionOf(config, gap, shown) !== null).length
            : 0;
        const heading = (
          <h3
            id={`gaps-severity-${severity}-title`}
            className={cn(
              'inline-block rounded-sm px-1.5 py-0.5 font-semibold',
              SEVERITY_STYLES[severity],
            )}
          >
            {`${t(`forgeRun.gaps.severity.${severity}`)} (${
              decided > 0
                ? t('forgeRun.gaps.withDecided', { gaps: number, count: decided })
                : number
            })`}
          </h3>
        );
        const list = objects.map((object) => (
          <div key={object} data-testid={`gaps-object-${object}`} className="flex flex-col gap-1">
            <h4 className="font-medium text-text-primary">{object}</h4>
            <ul className="flex flex-col gap-1">
              {ofSeverity
                .filter((gap) => gap.objectApiName === object)
                .map((gap) => {
                  const liftedBy = gapLiftedBy(gap, lifted);
                  return (
                    <GapItem
                      key={gap.id}
                      gap={gap}
                      shown={shown}
                      config={config}
                      decide={decide}
                      {...(target ? { target } : {})}
                      {...(onReadAgain ? { onReadAgain } : {})}
                      readingAgain={readingAgain}
                      {...(liftedBy ? { lifted: liftedBy } : {})}
                    />
                  );
                })}
            </ul>
          </div>
        ));
        return (
          <section
            key={severity}
            data-testid={`gaps-severity-${severity}`}
            aria-labelledby={`gaps-severity-${severity}-title`}
            className="flex flex-col gap-2"
          >
            {/* A graver group above it holds what refuses rows: this one is
                counted on its heading, and opened when asked for. */}
            {severity === gravest ? (
              <>
                <div>{heading}</div>
                {list}
              </>
            ) : (
              <details data-testid={`gaps-severity-${severity}-more`}>
                <summary className="cursor-pointer">{heading}</summary>
                <div className="mt-2 flex flex-col gap-2">{list}</div>
              </details>
            )}
          </section>
        );
      })}
      {unread.length > 0 && (
        <ul data-testid="gaps-unread" className="flex flex-col gap-0.5 text-status-warning">
          {/* A part can be unread more than once: the fields of two objects. */}
          {unread.map(({ source, part, reason }, index) => (
            <li key={`${source}-${part}-${String(index)}`}>
              {t('forgeRun.gaps.unread', {
                read: t(`forgeRun.gaps.readName.${source}`),
                part: partLabel(part),
                reason,
              })}
            </li>
          ))}
        </ul>
      )}
      {answeringNoGap.length > 0 && (
        <section
          data-testid="gaps-kept-decisions"
          aria-labelledby="gaps-kept-title"
          className="flex flex-col gap-1 border-t border-subtle pt-2"
        >
          <h3
            ref={keptTitleRef}
            id="gaps-kept-title"
            tabIndex={-1}
            className="font-semibold text-text-primary outline-hidden"
          >
            {t('forgeRun.gaps.kept.title')}
          </h3>
          <p className="text-text-secondary">{t('forgeRun.gaps.kept.hint')}</p>
          <ul className="flex flex-col gap-1">
            {answeringNoGap.map((kept) => {
              const label = keptLabel(t, kept);
              return (
                <li
                  key={keptDecisionKey(kept)}
                  data-testid={`gaps-kept-${keptDecisionKey(kept)}`}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="text-text-primary">{label}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid="gaps-kept-undo"
                    aria-label={t('forgeRun.gaps.undoLabel', { decision: label })}
                    onClick={() => undoDecision(kept)}
                  >
                    {t('forgeRun.gaps.undo')}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <div
        data-testid="gaps-tools"
        className="flex flex-wrap items-start gap-x-6 gap-y-2 border-t border-subtle pt-2"
      >
        <AdminChanges gaps={shown} lifted={lifted} />
        {/* Its form takes the line's width once opened. */}
        <ForgeSaveTemplate
          idPrefix="review-save-template"
          openerTestId="review-save-template-open"
          className="has-[form]:basis-full"
        />
      </div>
    </div>
  );
};
