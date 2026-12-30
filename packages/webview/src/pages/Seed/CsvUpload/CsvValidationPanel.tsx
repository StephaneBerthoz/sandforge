import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Check, AlertTriangle } from 'lucide-react';
import type { CsvCellForm, CsvValidationResult, CsvValidationError } from '@sandforge/shared';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { Accordion } from '../../../components/ui/Accordion';
import { ErrorBanner } from '../../../components/ui/ErrorBanner';
import { formatNumber } from '../../../utils/formatters';
import { requiredUnmappedWords } from './requiredUnmappedWords';

/** Props for the CsvValidationPanel component. */
export interface CsvValidationPanelProps {
  /** Validation result from the extension backend. */
  validationResult: CsvValidationResult;
  /** The rows of the file, which the share in error is taken on. */
  totalRows: number;
  /** Callback to return to the mapping step for corrections. */
  onBack: () => void;
  /** Callback to proceed with execution despite errors. */
  onProceed: () => void;
}

/** Maximum number of errors to show per group before truncating. */
const MAX_ERRORS_PER_GROUP = 20;

/** Error type display key mapping. */
const ERROR_TYPE_KEYS: Record<CsvValidationError['errorType'], string> = {
  type_mismatch: 'seed.csv.validation.errorTypes.type_mismatch',
  missing_required: 'seed.csv.validation.errorTypes.missing_required',
  length_exceeded: 'seed.csv.validation.errorTypes.length_exceeded',
  duplicate_external_id: 'seed.csv.validation.errorTypes.duplicate_external_id',
  invalid_picklist: 'seed.csv.validation.errorTypes.invalid_picklist',
};

/** How to write a cell in the form its field takes: the extension's words are English. */
export const EXPECTED_KEYS: Record<CsvCellForm, string> = {
  number: 'seed.csv.validation.expected.number',
  date: 'seed.csv.validation.expected.date',
  datetime: 'seed.csv.validation.expected.datetime',
  checkbox: 'seed.csv.validation.expected.checkbox',
  heldRecord: 'seed.csv.validation.expected.heldRecord',
};

/**
 * What is wrong with a cell, in the page's language. The extension's words,
 * which are English, stand in for it when its answer lacks a figure the
 * sentence needs.
 */
function problemOf(t: TFunction, error: CsvValidationError): string {
  const { field, errorType, expected, maxLength, length, firstRow, names } = error;
  if (expected) return t(EXPECTED_KEYS[expected]);
  if (names) return t('seed.csv.validation.problem.unnamed', names);
  if (errorType === 'missing_required') return t('seed.csv.validation.problem.empty', { field });
  if (errorType === 'invalid_picklist') {
    return t('seed.csv.validation.problem.notListed', { field });
  }
  if (errorType === 'length_exceeded' && maxLength !== undefined && length !== undefined) {
    return t('seed.csv.validation.problem.tooLong', {
      field,
      max: formatNumber(maxLength),
      length: formatNumber(length),
    });
  }
  if (errorType === 'duplicate_external_id' && firstRow !== undefined) {
    return t('seed.csv.validation.problem.repeated', { field, row: firstRow });
  }
  return error.message;
}

/**
 * Displays CSV validation results. When all rows are valid, shows a
 * success message with a proceed button. When errors exist, groups
 * them by error type in accordion sections with row/column details, under
 * the required fields no column goes to.
 * Allows "Proceed Anyway" only when errors affect less than 10% of rows.
 */
export const CsvValidationPanel: React.FC<CsvValidationPanelProps> = ({
  validationResult,
  totalRows,
  onBack,
  onProceed,
}) => {
  const { t } = useTranslation();

  const errorGroups = useMemo(() => {
    const groups: Record<string, CsvValidationError[]> = {};
    for (const error of validationResult.errors) {
      const key = error.errorType;
      if (!groups[key]) {
        groups[key] = [];
      }
      groups[key].push(error);
    }
    return groups;
  }, [validationResult.errors]);

  const requiredUnmapped = validationResult.requiredUnmapped ?? [];
  const canProceedAnyway =
    !validationResult.valid && validationResult.errorRowCount / Math.max(totalRows, 1) < 0.1;

  if (validationResult.valid) {
    return (
      <div className="flex flex-col items-center gap-4 py-6" data-testid="csv-validation-panel">
        <div className="flex items-center gap-2">
          <Check className="w-6 h-6 text-status-success" />
          <span
            className="text-sm font-medium text-status-success"
            data-testid="validation-success"
          >
            {t('seed.csv.validation.valid', { count: totalRows })}
          </span>
        </div>
        <Button variant="primary" size="sm" onClick={onProceed} data-testid="proceed-button">
          {t('seed.csv.wizard.execute')}
        </Button>
      </div>
    );
  }

  const accordionItems = Object.entries(errorGroups).map(([errorType, errors]) => {
    const typeKey = ERROR_TYPE_KEYS[errorType as CsvValidationError['errorType']] ?? errorType;
    const visible = errors.slice(0, MAX_ERRORS_PER_GROUP);
    const remaining = errors.length - MAX_ERRORS_PER_GROUP;

    return {
      title: `${t(typeKey)} (${formatNumber(errors.length)})`,
      defaultOpen: true,
      content: (
        <div className="flex flex-col gap-1">
          {visible.map((error, i) => (
            <div
              key={`${error.row}-${error.column}-${i}`}
              className="flex gap-2 text-xs py-1 border-b border-(--sf-border) last:border-b-0"
            >
              <Badge variant="default">{t('seed.csv.validation.row', { row: error.row })}</Badge>
              <span className="font-medium text-(--sf-text-primary)">{error.column}</span>
              <span className="text-(--sf-text-secondary) truncate">{problemOf(t, error)}</span>
              {/* bg-transparent: VS Code paints every <code> with textPreformat.background. */}
              {error.value && (
                <code className="bg-transparent text-status-error text-[10px]">{error.value}</code>
              )}
            </div>
          ))}
          {remaining > 0 && (
            <span
              className="text-xs text-(--sf-text-secondary) py-1"
              data-testid={`more-errors-${errorType}`}
            >
              {t('seed.csv.validation.andMore', { count: remaining })}
            </span>
          )}
        </div>
      ),
    };
  });

  return (
    <div className="flex flex-col gap-4" data-testid="csv-validation-panel">
      {/* What the file lacks as a whole, before what its rows hold. */}
      {requiredUnmapped.length > 0 && (
        <ErrorBanner
          message={requiredUnmappedWords(t, requiredUnmapped)}
          data-testid="validation-required-unmapped"
        />
      )}
      {/* Error summary */}
      {validationResult.errorCount > 0 && (
        <div className="flex items-center gap-2">
          <AlertTriangle className="w-5 h-5 text-status-error" />
          <span
            className="text-sm font-medium text-status-error"
            data-testid="validation-error-count"
          >
            {t('seed.csv.validation.errors', { count: validationResult.errorCount })}
          </span>
        </div>
      )}
      {validationResult.errorCount > validationResult.errors.length && (
        <span className="text-xs text-(--sf-text-secondary)" data-testid="validation-listed">
          {t('seed.csv.validation.listed', { shown: validationResult.errors.length })}
        </span>
      )}

      {/* Error groups accordion */}
      {accordionItems.length > 0 && (
        <Accordion items={accordionItems} data-testid="error-accordion" />
      )}

      {/* Action buttons */}
      <div className="flex gap-2" data-testid="validation-actions">
        <Button variant="secondary" size="sm" onClick={onBack} data-testid="back-button">
          {t('seed.csv.validation.fixAndRevalidate')}
        </Button>
        {canProceedAnyway && (
          <div className="flex flex-col gap-1">
            <Button
              variant="primary"
              size="sm"
              onClick={onProceed}
              data-testid="proceed-anyway-button"
            >
              {t('seed.csv.validation.proceedAnyway')}
            </Button>
            <span className="text-[10px] text-status-warning">
              {t(
                requiredUnmapped.length > 0
                  ? 'seed.csv.validation.warningProceedRequired'
                  : 'seed.csv.validation.warningProceed',
              )}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
