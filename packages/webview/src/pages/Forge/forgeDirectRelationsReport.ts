import type { ForgeDirectRelations as DirectRelationsSaid } from '@sandforge/shared';
import { saysSomething } from './ForgeDirectRelations';
import { reportCell } from './forgeResultsExport';

/**
 * What a run did with the relations of contacts with their own accounts, as a
 * section of the report its results copy; nothing when it had nothing to give.
 */
export function directRelationsReportLines(said: DirectRelationsSaid | undefined): string[] {
  if (!saysSomething(said)) return [];
  const { records, given, refusal, without, kept, wouldGive } = said;
  const row = (what: string, count: number, detail: string): string =>
    `| ${what} | ${String(count)} | ${reportCell(detail)} |`;
  return [
    '',
    '## Relations of Contacts With Their Own Accounts',
    '',
    '| | Records | Detail |',
    '|--|---------|--------|',
    row('Linked to the one the platform makes', records, ''),
    ...(wouldGive
      ? [row("Would be given the source's fields", wouldGive.records, wouldGive.fields.join(', '))]
      : [row("Given the source's fields", given, '')]),
    ...(refusal !== undefined ? [row('Refused', records - given, refusal)] : []),
    ...(without
      ? [
          row(
            'Given without a field the target refused',
            without.records,
            `${without.fields.join(', ')}: ${without.refusal}`,
          ),
        ]
      : []),
    ...(kept ? [row('Keep their own value', kept.records, kept.fields.join(', '))] : []),
  ];
}
