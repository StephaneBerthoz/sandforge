import type { TFunction } from 'i18next';
import type { RequiredFieldUnmapped } from '@sandforge/shared';

/**
 * What the map step and the check say of the fields every new record needs
 * that no column goes to: each by its label and its API name. An account's
 * name, in an org with person accounts, is said with the last name a person
 * account is asked for in its place.
 */
export function requiredUnmappedWords(
  t: TFunction,
  missing: readonly RequiredFieldUnmapped[],
): string {
  const named = ({ field, label }: { field: string; label: string }): string =>
    `${label} (${field})`;
  return t('seed.csv.validation.requiredUnmapped', {
    count: missing.length,
    fields: missing
      .map((field) =>
        field.forPersonAccounts
          ? t('seed.csv.validation.accountName', {
              name: named(field),
              lastName: named(field.forPersonAccounts),
            })
          : named(field),
      )
      .join(', '),
  });
}
