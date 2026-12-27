/**
 * What a preview and a result of `sandforge checkpoint` say of the records
 * made again whose required fields the rewind sets aside
 * (`remadeRequired.ts`): counted with the others, they were refused by the
 * org after a preview that announced them made.
 */

import {
  waysToWriteBack,
  type OrgCheckpoint,
  type RewindDiff,
  type RewindRecreatedObject,
} from '@sandforge/shared';

const count = (n: number): string => n.toLocaleString('en-US');

const them = (fields: readonly string[]): string => (fields.length === 1 ? 'it' : 'them');

/** Where a field its owner stopped comparing is compared again. */
const untickedIn = (fields: readonly string[], checkpoint: string): string =>
  `untick ${fields.join(', ')} in Stop comparing fields… of '${checkpoint}' in the Checkpoint panel`;

/** The lines a preview adds under the records it counts to make again. */
export function remadeRequiredLines(
  diff: Pick<RewindDiff, 'objects' | 'maskedSince'>,
  checkpoint: string,
): string[] {
  const lines: string[] = [];
  for (const { objectApiName, toRecreateRequired } of diff.objects) {
    const { madeUp, refused } = toRecreateRequired ?? {};
    if (madeUp) {
      const ways = waysToWriteBack(objectApiName, madeUp.fields, madeUp.fields, diff.maskedSince);
      const it = them(madeUp.fields);
      lines.push(
        `  of them, ${objectApiName} ${count(madeUp.count)} made with a made-up value in ` +
          `${madeUp.fields.join(', ')}: Salesforce makes no such record without ${it}, and ` +
          `DataOps masked ${it} since the checkpoint; the org stays masked. rewind ` +
          '--accept-unmask writes what the checkpoint holds instead, which unmasks the org' +
          (ways.untick.length > 0
            ? `, once you ${untickedIn(ways.untick, checkpoint)}, where you chose not to compare ` +
              them(ways.untick)
            : ''),
      );
    }
    if (refused) {
      const masked = refused.masked ?? [];
      const ways = waysToWriteBack(objectApiName, refused.fields, masked, diff.maskedSince);
      const steps = [
        ...(ways.untick.length > 0 ? [untickedIn(ways.untick, checkpoint)] : []),
        ...(ways.unmask ? ['give --accept-unmask, which unmasks the org'] : []),
      ];
      lines.push(
        `  of them, ${objectApiName} ${count(refused.count)} Salesforce will refuse: it makes no ` +
          `such record without ${refused.fields.join(', ')}, which the rewind leaves out ` +
          `(${[
            ...(masked.length > 0 ? ['masked by DataOps since the checkpoint'] : []),
            ...(ways.untick.length > 0 ? ['not compared, you chose'] : []),
          ].join('; ')}). To have them made: ${steps.join(', then ')}`,
      );
    }
  }
  return lines;
}

/** The lines a result adds for the records made again with a made-up value. */
export function madeUpLines(
  recreated: readonly RewindRecreatedObject[],
  checkpoint: Pick<OrgCheckpoint, 'name' | 'ignoredFields'>,
): string[] {
  const ignored = new Set(checkpoint.ignoredFields.map((field) => field.toLowerCase()));
  const made = recreated.flatMap((o) =>
    (o.madeUp ?? []).map((field) => `${o.objectApiName}.${field}`),
  );
  if (made.length === 0) return [];
  const chosen = made.filter((field) => ignored.has(field.toLowerCase()));
  return [
    `  made again with a made-up value in ${made.join(', ')}, which Salesforce requires and ` +
      `DataOps masked since the checkpoint: to write what ${made.length === 1 ? 'it' : 'they'} ` +
      'held before the masking, ' +
      (chosen.length > 0 ? `${untickedIn(chosen, checkpoint.name)}, then ` : '') +
      'rewind again with --accept-unmask, which unmasks the org',
  ];
}
