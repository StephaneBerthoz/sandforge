import React from 'react';
import { useTranslation } from 'react-i18next';
import type { FrozenWrittenBeforeStop } from '@sandforge/shared';
import { DataTable } from '../../components/ui/DataTable';

/** The counts of what a load a cancel or a failure stopped had written of an object. */
const WRITTEN_BEFORE_STOP_COUNTS = [
  'inserted',
  'placeholders',
  'failed',
  'deleted',
  'deactivated',
] as const;

/** The header of each of those counts, as the report names it. */
const WRITTEN_BEFORE_STOP_HEADERS: Record<(typeof WRITTEN_BEFORE_STOP_COUNTS)[number], string> = {
  inserted: 'frozen.report.inserted',
  placeholders: 'frozen.report.placeholders',
  failed: 'frozen.report.failed',
  deleted: 'frozen.report.purge.deleted',
  deactivated: 'frozen.report.purge.deactivated',
};

/** The records a stop kept from the target, headed as the preview heads those it is not to send. */
const NOT_SENT = { key: 'notSent', header: 'frozen.preview.notSent' } as const;

/**
 * What a load a cancel or a failure stopped had written per object before
 * it, as its error carries it (`writtenPerObject`): read from the host's
 * message, each kept only when it reads as one.
 *
 * @param value - The error's `writtenPerObject`, as it came.
 */
export function writtenAfterErrorOf(value: unknown): FrozenWrittenBeforeStop[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is FrozenWrittenBeforeStop => {
    if (typeof entry !== 'object' || entry === null) return false;
    const counts = entry as Record<string, unknown>;
    return (
      typeof counts.objectApiName === 'string' &&
      WRITTEN_BEFORE_STOP_COUNTS.every((count) => typeof counts[count] === 'number')
    );
  });
}

/** Props for {@link WrittenBeforeStop}. */
export interface WrittenBeforeStopProps {
  /** What was written per object, as {@link writtenAfterErrorOf} read it. */
  written: readonly FrozenWrittenBeforeStop[];
  /** The line above the table: which run it was. */
  title: string;
  /** Test id of the whole. */
  testId: string;
}

/**
 * What a Frozen load, or a checkpoint's replay, a cancel or a failure stopped
 * had written per object before it: no report follows such a run, and its
 * error says one count of them all. A column of a count nothing was written
 * of is left out, but what it inserted. The records the stop kept from the
 * target are counted beside. Nothing when it had written nothing.
 */
export const WrittenBeforeStop: React.FC<WrittenBeforeStopProps> = ({ written, title, testId }) => {
  const { t } = useTranslation();
  if (written.length === 0) return null;
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <span className="text-xs font-medium text-text-primary">{title}</span>
      <DataTable
        columns={[
          { key: 'objectApiName', header: t('frozen.control.object'), sortable: true },
          // The counts something of was written, as the report's columns name them.
          ...WRITTEN_BEFORE_STOP_COUNTS.filter(
            (count) => count === 'inserted' || written.some((o) => o[count] > 0),
          ).map((count) => ({
            key: count,
            header: t(WRITTEN_BEFORE_STOP_HEADERS[count]),
            align: 'right' as const,
          })),
          ...(written.some((o) => (o.notSent ?? 0) > 0)
            ? [{ key: NOT_SENT.key, header: t(NOT_SENT.header), align: 'right' as const }]
            : []),
        ]}
        data={written.map((o) => ({ ...o, notSent: o.notSent ?? 0 }))}
        keyExtractor={(row) => String(row.objectApiName)}
      />
    </div>
  );
};
