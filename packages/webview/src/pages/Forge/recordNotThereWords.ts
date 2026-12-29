import { orgDisplayName } from '@sandforge/shared';
import type { ForgeDiscoverErrorMessage } from '@sandforge/shared';
import i18n from '../../i18n';
import { useForgeStore } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';

/**
 * What the discovery screen says of a record to clone the source org does not
 * hold: the record, its object and the org, in the page's language, with what
 * to do; nothing for any other error.
 *
 * A record a saved template clones is a template to correct, and says how: the
 * next run of the template would meet the same record.
 */
export function recordNotThereWords(
  error: Partial<ForgeDiscoverErrorMessage['payload']>,
): string | undefined {
  if (error.code !== 'RECORD_NOT_FOUND' || error.objectApiName === undefined) return undefined;
  const { config, formLeft, templates } = useForgeStore.getState();
  const source = useOrgStore.getState().orgs.find((org) => org.id === config?.sourceOrgId);
  const named = {
    object: error.objectApiName,
    record: config?.recordId ?? '',
    org: orgDisplayName(source),
  };
  if (error.filtered === true) return i18n.t('forge.recordGone.filtered', named);
  const said = i18n.t('forge.recordGone.object', named);
  const template =
    formLeft?.inputMode === 'template'
      ? templates.find((saved) => saved.id === formLeft.selectedTemplate)
      : undefined;
  return template
    ? `${said} ${i18n.t('forge.recordGone.template', { name: template.name })}`
    : said;
}
