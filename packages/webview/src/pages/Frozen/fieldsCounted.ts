import { formatNumber } from '../../utils/formatters';

/** Fields with how many of their values, as a note lists them: `Object.Field (3)`. */
export function fieldsCounted(
  fields: ReadonlyArray<{ field: string; values: number }> = [],
): string {
  return fields.map(({ field, values }) => `${field} (${formatNumber(values)})`).join(', ');
}
