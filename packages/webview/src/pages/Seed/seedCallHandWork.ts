import type { TFunction } from 'i18next';
import { isHandWorkObject } from '@sandforge/shared';
import type { SeedRunRemovalInfo } from '@sandforge/shared';
import { formatStoredDate } from '../../utils/formatters';

/**
 * What the sweep that settles a seed's call leaves to delete by hand, for an
 * object people fill by hand: of the accounts or contacts nothing ties to the
 * seed, it deletes those it knows by the values the call sent, and lists the
 * others. Undefined for any other object, whose records of the call the sweep
 * takes.
 *
 * @param startedAt - When the seed began: what its records are looked for from, when its file dates no call.
 */
export function callHandWorkSaid(
  t: TFunction,
  call: NonNullable<SeedRunRemovalInfo['inFlight']>,
  startedAt: string,
): string | undefined {
  if (!isHandWorkObject(call.objectApiName)) return undefined;
  return t('seed.removal.callHandWork', {
    object: call.objectApiName,
    since: formatStoredDate(call.at ?? startedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
  });
}
