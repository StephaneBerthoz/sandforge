import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useForgeStore } from '../../stores/useForgeStore';
import type {
  ForgeAnonymizationCategory,
  AnonymizationMethod,
  ForgeGraph,
} from '@sandforge/shared';
import {
  FORGE_ANONYMIZATION_PRESETS,
  findForgeAnonymizationPreset,
  orgClassificationLabel,
  orgClassifiedFieldsOf,
} from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { ReviewTextsLikeNames } from './ReviewTextsLikeNames';
import type { ForgeClassificationState } from './useForgeClassification';
import type { ForgeTextsLikeNamesState } from './useForgeTextsLikeNames';

/** All anonymization categories in display order. */
const CATEGORIES: ForgeAnonymizationCategory[] = [
  'email',
  'phone',
  'name',
  'address',
  'ssn_id',
  'financial',
  'other',
];

/** All available anonymization methods. */
const METHODS: AnonymizationMethod[] = [
  'fake',
  'mask',
  'hash',
  'nullify',
  'redact',
  'shuffle',
  'truncate',
  'preserve_format',
  'age_band',
  'generalize',
];

/** i18n keys for each PII category label. */
const CATEGORY_LABEL_KEYS: Record<ForgeAnonymizationCategory, string> = {
  email: 'forgeRun.anonCategory.email',
  phone: 'forgeRun.anonCategory.phone',
  name: 'forgeRun.anonCategory.name',
  address: 'forgeRun.anonCategory.address',
  ssn_id: 'forgeRun.anonCategory.ssn_id',
  financial: 'forgeRun.anonCategory.financial',
  other: 'forgeRun.anonCategory.other',
};

/** What Review says of the classified fields the run copies as they are, by why it does. */
const COPIED_TEXTS = [
  {
    kind: 'checkbox',
    text: 'forgeRun.review.classification.copiedCheckbox',
    testId: 'anonymization-classification-copied-checkbox',
  },
  {
    kind: 'optOut',
    text: 'forgeRun.review.classification.copiedOptOut',
    testId: 'anonymization-classification-copied-opt-out',
  },
  {
    kind: 'time',
    text: 'forgeRun.review.classification.copied',
    testId: 'anonymization-classification-copied',
  },
] as const;

/** Props of {@link ReviewAnonymizationTab}. */
export interface ReviewAnonymizationTabProps {
  /** Review's read of how the source org classifies the run's fields (`useForgeClassification`). */
  classification?: ForgeClassificationState;
  /** Review's read of the texts no rule replaces that read as someone's name (`useForgeTextsLikeNames`). */
  textsLikeNames?: ForgeTextsLikeNamesState;
}

/**
 * The objects whose classification the org refused to read, grouped by what
 * it answered: one line for each answer.
 */
function refusalsOf(
  read: NonNullable<ForgeGraph['classification']>,
): Array<{ objects: string[]; message: string }> {
  const byMessage = new Map<string, string[]>();
  for (const refused of read.refused) {
    byMessage.set(refused.message, [
      ...(byMessage.get(refused.message) ?? []),
      refused.objectApiName,
    ]);
  }
  return [...byMessage].map(([message, objects]) => ({ objects, message }));
}

/**
 * The fields the source org classifies as personal in Setup, each said
 * "classified by the org" with its groups and level, the read's requests, and
 * what the org refused to say: a field an admin put in GDPR is anonymized as
 * the fields discovery found are, whatever its name.
 */
const ReviewOrgClassification: React.FC<{
  graph: ForgeGraph | null;
  state?: ForgeClassificationState;
}> = ({ graph, state }) => {
  const { t } = useTranslation();
  const leftOut = useForgeStore((s) => s.config?.fieldExclusions);
  if (state?.pending) {
    return (
      <p
        className="text-xs text-text-secondary"
        role="status"
        data-testid="anonymization-classification-reading"
      >
        {t('forgeRun.review.classification.reading')}
      </p>
    );
  }
  if (state?.error) {
    return (
      <p className="text-xs text-status-warning" data-testid="anonymization-classification-error">
        {t('forgeRun.review.classification.error', { error: state.error })}
      </p>
    );
  }
  const read = graph?.classification;
  if (!graph || !read) return null;
  const classified = orgClassifiedFieldsOf(graph);
  const copied = (read.copied ?? []).filter(
    (c) => !leftOut?.[c.objectApiName]?.includes(c.fieldApiName),
  );
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid="anonymization-classification">
      <p className="text-text-secondary">
        {classified.length > 0
          ? t('forgeRun.review.classification.found', {
              count: classified.length,
              formatted: formatNumber(classified.length),
            })
          : t('forgeRun.review.classification.none')}{' '}
        {t('forgeRun.review.classification.requests', {
          count: read.requests,
          formatted: formatNumber(read.requests),
        })}
      </p>
      {classified.length > 0 && (
        <ul className="flex flex-col gap-0.5" data-testid="anonymization-classified">
          {classified.map((field) => (
            <li
              key={`${field.objectApiName}.${field.fieldApiName}`}
              className="text-text-primary"
              data-testid={`anonymization-classified-${field.objectApiName}.${field.fieldApiName}`}
            >
              <span className="font-mono">
                {field.objectApiName}.{field.fieldApiName}
              </span>{' '}
              <span className="text-text-secondary">
                {t('forgeRun.review.classification.field', {
                  classes: orgClassificationLabel(field.classification),
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {read.hidden && read.hidden.length > 0 && (
        <p className="text-status-warning" data-testid="anonymization-classification-hidden">
          {t('forgeRun.review.classification.hidden', {
            fields: read.hidden
              .map(
                (h) =>
                  `${h.objectApiName}.${h.fieldApiName} (${orgClassificationLabel(h.classification)})`,
              )
              .join(', '),
          })}
        </p>
      )}
      {COPIED_TEXTS.map(({ kind, text, testId }) => {
        const fields = copied.filter((c) => c.kind === kind);
        return fields.length > 0 ? (
          <p key={kind} className="text-status-warning" data-testid={testId}>
            {t(text, {
              fields: fields
                .map(
                  (c) =>
                    `${c.objectApiName}.${c.fieldApiName} (${orgClassificationLabel(c.classification)})`,
                )
                .join(', '),
            })}
          </p>
        ) : null;
      })}
      {refusalsOf(read).map((refusal) => (
        <p
          key={refusal.message}
          className="text-status-warning"
          data-testid="anonymization-classification-refused"
        >
          {t('forgeRun.review.classification.refused', {
            objects: refusal.objects.join(', '),
            message: refusal.message,
          })}
        </p>
      ))}
    </div>
  );
};

/**
 * Anonymization tab within the Forge Review phase.
 *
 * Opens on the switch that anonymizes the fields discovery found personal,
 * for the run Review shows; on, the fields the source org classifies as
 * personal, the texts no rule replaces that read as someone's name, then a table with one row per PII category and a dropdown to
 * select the anonymization method for each category.
 */
export const ReviewAnonymizationTab: React.FC<ReviewAnonymizationTabProps> = ({
  classification,
  textsLikeNames,
}) => {
  const { t } = useTranslation();
  const rules = useForgeStore((s) => s.anonymizationRules);
  const setRule = useForgeStore((s) => s.setAnonymizationRule);
  const graph = useForgeStore((s) => s.graph);
  const applyPreset = useForgeStore((s) => s.applyAnonymizationPreset);
  const anonymizePII = useForgeStore((s) => s.config?.anonymizePII ?? false);
  const everything = useForgeStore((s) => s.config?.anonymizationMode === 'everything');
  const setAnonymizePII = useForgeStore((s) => s.setAnonymizePII);
  const piiFieldCount = graph?.nodes.reduce((sum, n) => sum + n.piiFields.length, 0) ?? 0;

  return (
    <div data-testid="review-anonymization-tab" className="flex flex-col gap-3">
      <label className="flex items-center gap-2 text-xs text-text-primary cursor-pointer">
        <input
          type="checkbox"
          data-testid="anonymization-switch"
          checked={anonymizePII}
          onChange={(e) => setAnonymizePII(e.target.checked)}
        />
        <span>{t('forgeRun.review.anonymizeTheseFields', { count: piiFieldCount })}</span>
      </label>
      {!anonymizePII && (
        <p className="text-xs text-text-secondary" data-testid="anonymization-off">
          {t('forgeRun.review.anonymizationOff')}
        </p>
      )}
      {anonymizePII && everything && (
        <p className="text-xs text-text-primary" data-testid="anonymization-everything">
          {t('forgeRun.review.everything')}
        </p>
      )}
      {anonymizePII && <ReviewOrgClassification graph={graph} state={classification} />}
      {anonymizePII && textsLikeNames && <ReviewTextsLikeNames read={textsLikeNames} />}
      {anonymizePII && (
        <ReviewAnonymizationMethods
          piiFieldCount={piiFieldCount}
          rules={rules}
          setRule={setRule}
          applyPreset={applyPreset}
        />
      )}
    </div>
  );
};

/** Props of {@link ReviewAnonymizationMethods}. */
interface ReviewAnonymizationMethodsProps {
  piiFieldCount: number;
  rules: Record<ForgeAnonymizationCategory, AnonymizationMethod>;
  setRule: (category: ForgeAnonymizationCategory, method: AnonymizationMethod) => void;
  applyPreset: (
    rules: ReadonlyArray<{ objectApiName: string; fieldNames: readonly string[] }>,
  ) => void;
}

/** The methods a run that anonymizes applies, per category, and the preset that sets them. */
const ReviewAnonymizationMethods: React.FC<ReviewAnonymizationMethodsProps> = ({
  piiFieldCount,
  rules,
  setRule,
  applyPreset,
}) => {
  const { t } = useTranslation();
  // In the store, not in this tab: a run's results save it with the run as a
  // template, and applying the template brings it back.
  const presetId = useForgeStore((s) => s.anonymizationPresetId);
  const setPresetId = useForgeStore((s) => s.setAnonymizationPresetId);
  const handlePresetChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const id = e.target.value;
      setPresetId(id);
      const preset = findForgeAnonymizationPreset(id);
      if (preset) applyPreset(preset.rules);
    },
    [applyPreset, setPresetId],
  );

  return (
    <>
      <p className="text-xs text-text-secondary">
        {t('forgeRun.review.anonymizationDesc', {
          defaultValue:
            '{{count}} PII fields detected. Configure anonymization method per category.',
          count: piiFieldCount,
        })}
      </p>

      <div
        data-testid="anonymization-preset-selector"
        className="rounded-lg border border-subtle bg-surface-1 p-3 flex items-center gap-2"
      >
        <label
          htmlFor="anonymization-preset"
          className="text-xs font-medium text-text-primary shrink-0"
        >
          {t('forgeRun.review.preset', 'Preset')}
        </label>
        <select
          id="anonymization-preset"
          data-testid="anonymization-preset-select"
          value={presetId}
          onChange={handlePresetChange}
          className="flex-1 bg-surface-3 text-text-primary text-xs rounded-sm px-2 py-1 border border-subtle"
        >
          <option value="">{t('forgeRun.review.presetCustom', 'Custom (no preset)')}</option>
          {FORGE_ANONYMIZATION_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {presetId && (
          <span
            data-testid="anonymization-preset-description"
            className="text-[10px] text-text-secondary max-w-[40%] truncate"
            title={findForgeAnonymizationPreset(presetId)?.description ?? ''}
          >
            {findForgeAnonymizationPreset(presetId)?.description}
          </span>
        )}
      </div>

      <div className="rounded-lg border border-subtle overflow-hidden">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-subtle bg-surface-2">
              <th className="text-left px-3 py-2 text-text-secondary font-medium">
                {t('forgeRun.review.category', 'Category')}
              </th>
              <th className="text-left px-3 py-2 text-text-secondary font-medium">
                {t('forgeRun.review.method', 'Method')}
              </th>
            </tr>
          </thead>
          <tbody>
            {CATEGORIES.map((cat) => (
              <tr
                key={cat}
                data-testid={`anon-row-${cat}`}
                className="border-b border-subtle last:border-b-0"
              >
                <td className="px-3 py-2 text-text-primary">{t(CATEGORY_LABEL_KEYS[cat])}</td>
                <td className="px-3 py-2">
                  <select
                    data-testid={`anon-select-${cat}`}
                    // One select per row, and the only visible label is the
                    // category in the cell beside it.
                    aria-label={t('a11y.anonymizationMethodFor', {
                      category: t(CATEGORY_LABEL_KEYS[cat]),
                    })}
                    value={rules[cat]}
                    onChange={(e) => setRule(cat, e.target.value as AnonymizationMethod)}
                    className="bg-surface-3 text-text-primary text-xs rounded-sm px-2 py-1 border border-subtle"
                  >
                    {METHODS.map((m) => (
                      <option key={m} value={m}>
                        {t(`forgeRun.anonMethod.${m}`)}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
};
