import type { ListedAnonymizationTemplate } from '@sandforge/shared';
import type { TFunction } from 'i18next';

/** What the templates that ship are described with, by their id. */
const DESCRIPTIONS: Readonly<Record<string, string>> = {
  'tpl-gdpr-standard': 'dataops.shipped.gdprStandard',
  'tpl-ccpa-california': 'dataops.shipped.ccpaCalifornia',
  'tpl-hipaa-health': 'dataops.shipped.hipaaHealth',
  'tpl-sandbox-scrub': 'dataops.shipped.sandboxScrub',
  'tpl-gdpr-complete': 'dataops.shipped.gdprComplete',
};

/**
 * The templates as the page lists them: the automatic one named and described
 * in the panel's language, as the texts that send the reader to it name it,
 * and one that ships described in it. The extension gives them in English,
 * which its files and logs keep; one that ships keeps its name, which the
 * command line and a pipeline's step call it by, and one saved both.
 */
export function inPageWords(
  t: TFunction,
  templates: readonly ListedAnonymizationTemplate[],
): ListedAnonymizationTemplate[] {
  return templates.map((template) => {
    if (template.automatic === true) {
      return {
        ...template,
        name: t('dataops.automatic.name'),
        description: t('dataops.automatic.description'),
      };
    }
    const description = template.saved === true ? undefined : DESCRIPTIONS[template.id];
    return description === undefined ? template : { ...template, description: t(description) };
  });
}
