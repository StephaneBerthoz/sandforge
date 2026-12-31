import React, { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useForgeStore } from '../../stores/useForgeStore';
import type {
  ForgeAnonymizationCategory,
  AnonymizationMethod,
  ForgeGraph,
} from '@sandforge/shared';
import { findForgeAnonymizationPreset } from '@sandforge/shared';
import { OptOutsLeft, OrgClassificationNotes, PersonObjectsTaken } from './OrgClassificationNotes';
import { personalFieldsPicked, type PersonalFieldsReadSaid } from '../../utils/forgePersonalFields';
import { ReviewFieldsAsRead } from './ReviewFieldsAsRead';
import { defaultOwnersOf } from './ReviewOwnersChoice';
import { ReviewPersonalFieldsRead } from './ReviewPersonalFieldsRead';
import { ReviewTextsLikeNames } from './ReviewTextsLikeNames';
import { namesOfWholeTables } from './namesOfWholeTables';
import { presetWords, presetsInPageWords } from './presetWords';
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

/** Props of {@link ReviewAnonymizationTab}. */
export interface ReviewAnonymizationTabProps {
  /** Review's read of how the source org classifies the run's fields (`useForgeClassification`). */
  classification?: ForgeClassificationState;
  /** Review's read of the texts no rule replaces that read as someone's name (`useForgeTextsLikeNames`). */
  textsLikeNames?: ForgeTextsLikeNamesState;
  /**
   * What the read of the personal fields leaves to say, of a graph no
   * discovery of this run named them on (`personalFieldsReadSaid`).
   */
  fieldsRead?: PersonalFieldsReadSaid | null;
}

/**
 * How the source org classifies the fields of the run, as Review reads it:
 * under way, failed, or what it answered (`OrgClassificationNotes`).
 */
const ReviewOrgClassification: React.FC<{
  graph: ForgeGraph | null;
  state?: ForgeClassificationState;
}> = ({ graph, state }) => {
  const { t } = useTranslation();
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
  // Read for some of them, the notes name those that were not.
  if (state?.error && !graph?.classification?.readFor?.length) {
    return (
      <p className="text-xs text-status-warning" data-testid="anonymization-classification-error">
        {t('forgeRun.review.classification.error', { error: state.error })}
      </p>
    );
  }
  return <OrgClassificationNotes graph={graph} />;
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
  fieldsRead = null,
}) => {
  const { t } = useTranslation();
  const rules = useForgeStore((s) => s.anonymizationRules);
  const setRule = useForgeStore((s) => s.setAnonymizationRule);
  const graph = useForgeStore((s) => s.graph);
  const applyPreset = useForgeStore((s) => s.applyAnonymizationPreset);
  const anonymizePII = useForgeStore((s) => s.config?.anonymizePII ?? false);
  const everything = useForgeStore((s) => s.config?.anonymizationMode === 'everything');
  const ofWholeTables = useForgeStore(namesOfWholeTables);
  const ownersKept = useForgeStore(
    ({ config }) => config !== null && (config.owners ?? defaultOwnersOf(config)) === 'same',
  );
  const setAnonymizePII = useForgeStore((s) => s.setAnonymizePII);
  const fieldExclusions = useForgeStore((s) => s.config?.fieldExclusions);
  const picked = useMemo(
    () => personalFieldsPicked(graph, fieldExclusions),
    [graph, fieldExclusions],
  );
  const piiFieldCount = picked.found;
  // Not counted while they are read, nor where none was found and some were not read.
  const counted = fieldsRead === null || (!fieldsRead.reading && piiFieldCount > 0);
  const partly = anonymizePII && counted && picked.left.length > 0;

  return (
    <div data-testid="review-anonymization-tab" className="flex flex-col gap-3">
      <label className="flex items-center gap-2 text-xs text-text-primary cursor-pointer">
        <input
          type="checkbox"
          data-testid="anonymization-switch"
          checked={anonymizePII}
          onChange={(e) => setAnonymizePII(e.target.checked)}
        />
        <span>
          {partly
            ? t('forgeRun.review.anonymizePicked', {
                anonymized: picked.anonymized,
                found: piiFieldCount,
              })
            : counted && piiFieldCount > 0
              ? t('forgeRun.review.anonymizeTheseFields', { count: piiFieldCount })
              : t('forgeRun.review.personalFields.anonymize')}
        </span>
      </label>
      {fieldsRead && <ReviewPersonalFieldsRead read={fieldsRead} anonymizes={anonymizePII} />}
      {partly && <ReviewFieldsAsRead picked={picked} />}
      {!anonymizePII && (
        <p className="text-xs text-text-secondary" data-testid="anonymization-off">
          {t('forgeRun.review.anonymizationOff')}
        </p>
      )}
      {anonymizePII && everything && (
        <p className="text-xs text-text-primary" data-testid="anonymization-everything">
          {t(ofWholeTables ? 'forgeRun.review.everythingTables' : 'forgeRun.review.everything')}
        </p>
      )}
      {anonymizePII && everything && ownersKept && (
        <p className="text-xs text-text-primary" data-testid="anonymization-owners-kept">
          {t('forgeRun.review.everythingOwnersKept')}
        </p>
      )}
      {anonymizePII && <ReviewOrgClassification graph={graph} state={classification} />}
      {anonymizePII && <OptOutsLeft graph={graph} />}
      {anonymizePII && <PersonObjectsTaken graph={graph} />}
      {anonymizePII && textsLikeNames && <ReviewTextsLikeNames read={textsLikeNames} />}
      {anonymizePII && (
        <ReviewAnonymizationMethods
          piiFieldCount={counted ? piiFieldCount : null}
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
  /** The personal fields found, or null while they are not all known. */
  piiFieldCount: number | null;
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
  const dropTemplateChoice = useForgeStore((s) => s.dropTemplateChoice);
  const handlePresetChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const id = e.target.value;
      // Picked here, it is the user's: what a template chose goes.
      dropTemplateChoice();
      setPresetId(id);
      const preset = findForgeAnonymizationPreset(id);
      if (preset) applyPreset(preset.rules);
    },
    [applyPreset, dropTemplateChoice, setPresetId],
  );

  return (
    <>
      {piiFieldCount !== null && (
        <p className="text-xs text-text-secondary">
          {t('forgeRun.review.anonymizationDesc', {
            defaultValue:
              '{{count}} PII fields detected. Configure anonymization method per category.',
            count: piiFieldCount,
          })}
        </p>
      )}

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
          {presetsInPageWords(t).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {presetId && (
          <span
            data-testid="anonymization-preset-description"
            className="text-[10px] text-text-secondary max-w-[40%] truncate"
            title={presetWords(t, presetId)?.description ?? ''}
          >
            {presetWords(t, presetId)?.description}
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
