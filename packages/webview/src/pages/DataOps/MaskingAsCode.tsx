import React from 'react';
import { useTranslation } from 'react-i18next';
import { maskingAsCode } from '@sandforge/shared';
import type { ListedAnonymizationTemplate } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { AsCodeCopy } from '../../components/ui/AsCodeCopy';

/**
 * A masking as code, under its run: the line that masks the org again with
 * the template from a terminal, a dry run first, and the mask resource of
 * `sandforge.yaml` it is. A template of the user's is read by the line from
 * its file, as Export… writes it beside the template, and goes into the
 * resource as the file's own set of rules. Every personal field has a line
 * and no resource: a mask resource does not take it.
 */
export const MaskingAsCode: React.FC<{ template: ListedAnonymizationTemplate; orgId: string }> = ({
  template,
  orgId,
}) => {
  const { t } = useTranslation();
  const alias = useOrgStore((s) => s.orgs.find((org) => org.id === orgId)?.alias);
  if (alias === undefined) return null;
  const code = maskingAsCode({ template, org: alias });
  const note =
    code.rulesFile !== undefined
      ? t('dataops.asCode.rulesFileNote', { file: code.rulesFile })
      : code.yaml === undefined
        ? t('dataops.asCode.automaticNote')
        : undefined;
  return (
    <AsCodeCopy
      line={code.line}
      {...(code.yaml !== undefined ? { yaml: code.yaml } : {})}
      testId="anonymize-result-code"
      {...(note !== undefined ? { note } : {})}
    />
  );
};
