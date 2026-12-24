import type { ListedAnonymizationTemplate } from '@sandforge/shared';
import type { TFunction } from 'i18next';

/**
 * The templates as the page lists them: the automatic one named and described
 * in the panel's language, as the texts that send the reader to it name it.
 * The extension gives them in English, which its files and logs keep; a
 * template that ships under the name of a law, or one saved, keeps its own.
 */
export function inPageWords(
  t: TFunction,
  templates: readonly ListedAnonymizationTemplate[],
): ListedAnonymizationTemplate[] {
  return templates.map((template) =>
    template.automatic === true
      ? {
          ...template,
          name: t('dataops.automatic.name'),
          description: t('dataops.automatic.description'),
        }
      : template,
  );
}
