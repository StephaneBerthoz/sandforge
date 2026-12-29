import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../utils/formatters';

/** Of a masking, a phone or email field the org refused as the template writes it. */
interface ContactPointWritten {
  /** The object and its field: `Contact.Phone`. */
  field: string;
  kind: 'email' | 'phone';
  otherForm: number;
  emptied: number;
}

/** What the last masking says of its objects, beside what it masked and left. */
export interface MaskingObjectNotesSaid {
  contactPoints: readonly ContactPointWritten[];
}

const count = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0);

const records = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> => typeof item === 'object' && item !== null,
      )
    : [];

/** Those of a masking's answer. */
export function readMaskingObjectNotes(
  answer: Record<string, unknown> | null,
): MaskingObjectNotesSaid {
  return {
    contactPoints: records(answer?.objects).flatMap(({ objectApiName, contactPoints }) =>
      records(contactPoints).map((point) => ({
        field: `${String(objectApiName)}.${String(point.field)}`,
        kind: point.kind === 'email' ? 'email' : 'phone',
        otherForm: count(point.otherForm),
        emptied: count(point.emptied),
      })),
    ),
  };
}

/**
 * The phones and emails the org refused as the template masks them: how many
 * records hold a number or an address of no one there instead, and how many
 * nothing.
 */
export const MaskingObjectNotes: React.FC<{ said: MaskingObjectNotesSaid }> = ({ said }) => {
  const { t } = useTranslation();
  const lines = said.contactPoints.flatMap(({ field, kind, otherForm, emptied }) => {
    const of = (written: number) => ({ count: written, formatted: formatNumber(written), field });
    return [
      ...(otherForm > 0
        ? [
            t(
              kind === 'phone' ? 'dataops.snapshot.otherPhone' : 'dataops.snapshot.otherEmail',
              of(otherForm),
            ),
          ]
        : []),
      ...(emptied > 0 ? [t('dataops.snapshot.pointEmptied', of(emptied))] : []),
    ];
  });
  if (lines.length === 0) return null;
  return (
    <div role="status" data-testid="anonymize-object-notes">
      {lines.map((line) => (
        <p key={line} className="text-xs text-text-primary">
          {line}
        </p>
      ))}
    </div>
  );
};
