import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  groupRecordErrors,
  translateError,
  type ErrorHintModule,
  type RecordErrorGroup,
} from '@sandforge/shared';
import { runFileStopWords } from '../../utils/runFileStop';
import { useRunNoteText } from '../../utils/useRunNotes';
import { ErrorExplanation } from './ErrorExplanation';

/** Groups shown open; the others are one click away. */
const OPEN_GROUPS = 3;

const asItCame = (text: string): string => text;

/** Props for the RecordErrorGroups section. */
export interface RecordErrorGroupsProps {
  /** The object whose records were refused, which names the test ids. */
  objectApiName: string;
  /** The refusals the run posted for it, one per record: at most the first ones. */
  errors: readonly string[];
  /** The same, grouped by the run itself, which counted every one of them: read in place of `errors`. */
  groups?: readonly RecordErrorGroup[];
  /** How many of its records the org refused, all of them, when the run counted them. */
  recordsFailed?: number;
  /**
   * Of those, how many `errors` says the refusals of, when the list holds
   * more than refusals — a Sync run's notes come after them. The list's own
   * length by default, or what `groups` counts.
   */
  recordsListed?: number;
  /**
   * Of the errors, those that say why the run left records out before it sent
   * any, each with how many: counted as so many records, not as one refusal.
   */
  skips?: ReadonlyArray<{ reason: string; records: number }>;
  /** The module the results are of, whose wording of a hint differs. */
  module?: ErrorHintModule;
  /** What every test id starts with: the results page the section is on. */
  testIdPrefix: string;
  /**
   * How the page says a line that is no row's: a Sync run's notes come with
   * its refusals, in words of their own. As it came by default.
   */
  sayOther?: (text: string) => string;
}

/**
 * The refusals of one object of a run, grouped by what refused them: "50 ×
 * STANDARD_PRICE_NOT_DEFINED" with one example, what it means and what to do,
 * in place of fifty identical red lines of ten pixels. The three largest
 * groups are open. When the run posted fewer refusals than it counted, the
 * groups say they are of the first ones only.
 *
 * Seed's results grouped this way; Sync's printed one line per refused record,
 * with no count, uncapped.
 */
export const RecordErrorGroups: React.FC<RecordErrorGroupsProps> = ({
  objectApiName,
  errors,
  groups: counted,
  recordsFailed,
  skips,
  recordsListed = counted?.reduce((sum, group) => sum + group.count, 0) ?? errors.length,
  module,
  testIdPrefix,
  sayOther = asItCame,
}) => {
  const { t } = useTranslation();
  const rowText = useRunNoteText();
  const noteText = (text: string): string => {
    const said = rowText(text);
    return said === text ? sayOther(text) : said;
  };
  const groups = useMemo(
    () =>
      (counted ?? groupRecordErrors(errors)).map((group) => ({
        ...group,
        hint: translateError(group.example, { code: group.code, module }),
      })),
    [counted, errors, module],
  );
  if (groups.length === 0) return null;

  return (
    <div
      className="flex flex-col gap-1 text-xs"
      data-testid={`${testIdPrefix}-errors-${objectApiName}`}
    >
      {groups.map((group, index) => {
        const left = skips?.find(({ reason }) => reason === group.example);
        if (left) {
          return (
            <p
              key={group.example}
              className="wrap-break-word text-text-primary"
              data-testid={`${testIdPrefix}-skipped-${objectApiName}-${index}`}
            >
              {t('common.recordErrors.group', { n: left.records, reason: noteText(left.reason) })}
            </p>
          );
        }
        return (
          <details
            key={`${group.code ?? ''}:${group.fields.join(',')}:${group.example}`}
            open={index < OPEN_GROUPS}
            data-testid={`${testIdPrefix}-error-group-${objectApiName}-${index}`}
          >
            <summary className="cursor-pointer text-status-error">
              {t('common.recordErrors.group', {
                n: group.count,
                reason: group.code ?? noteText(runFileStopWords(t, group.example)),
              })}
              {group.fields.length > 0 && (
                <span className="text-text-primary"> ({group.fields.join(', ')})</span>
              )}
            </summary>
            <div className="ml-3 mt-0.5 flex flex-col gap-1 text-text-primary">
              {/* A text with no code is its own reason, already read above. */}
              {group.code !== null && <p className="wrap-break-word">{noteText(group.example)}</p>}
              {group.hint && <ErrorExplanation hint={group.hint} />}
            </div>
          </details>
        );
      })}
      {recordsFailed !== undefined && recordsListed < recordsFailed && (
        <p
          className="text-text-secondary"
          data-testid={`${testIdPrefix}-errors-listed-${objectApiName}`}
        >
          {t('common.recordErrors.listed', { listed: recordsListed, failed: recordsFailed })}
        </p>
      )}
    </div>
  );
};
