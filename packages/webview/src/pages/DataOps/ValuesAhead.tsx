import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AnonymizeCoverageObject } from '@sandforge/shared';
import { valuesAheadLines } from './maskedValueLines';

/**
 * Before Apply, the fields of what the template masks whose rule the org does
 * not take on every record, a line each: nothing where every rule goes as it
 * is.
 */
export const ValuesAhead: React.FC<{ objects?: readonly AnonymizeCoverageObject[] }> = ({
  objects = [],
}) => {
  const { t } = useTranslation();
  const lines = valuesAheadLines(t, objects);
  if (lines.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-1 rounded border border-status-warning p-2"
      data-testid="anonymize-values-ahead"
    >
      {lines.map((line) => (
        <p key={line} className="text-xs text-text-primary">
          {line}
        </p>
      ))}
    </div>
  );
};
