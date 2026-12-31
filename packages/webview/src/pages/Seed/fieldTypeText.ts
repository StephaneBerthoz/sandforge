import type { TFunction } from 'i18next';
import { isForgeGapDetailValue } from '@sandforge/shared';

/**
 * A field's type in the reader's words, those Forge's Review says it with:
 * the describe's own word (`string`, `multipicklist`) is a code. A type
 * without words stays as the org names it.
 */
export function fieldTypeText(type: string, t: TFunction): string {
  const code = [type, type.toLowerCase()].find((name) => isForgeGapDetailValue('type', name));
  return code === undefined ? type : t(`common.fieldType.${code}`);
}
