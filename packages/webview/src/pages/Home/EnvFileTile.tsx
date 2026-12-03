import React from 'react';
import { useTranslation } from 'react-i18next';
import { FileCode } from 'lucide-react';
import { ALIAS_PLACEHOLDER, aliasWordOf, commandLineOf, orgDisplayName } from '@sandforge/shared';
import type { ConfigEnvFilesResponse, SalesforceOrg } from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { BentoTile } from '../../components/ui/BentoGrid';
import { AdminCopy } from '../../components/ui/AdminCopy';

/** Props for {@link EnvFileTile}. */
export interface EnvFileTileProps {
  /** The org Home is about: the one selected, which the line plans the file on. */
  org: SalesforceOrg | undefined;
}

/**
 * The line that plans the workspace's `sandforge.yaml` on the org selected,
 * when the workspace holds one: `npx sandforge env plan --org <alias>`, the
 * file named when it is not at the root. A team declares its test data in
 * that file, and the panel used to know nothing of it. Plan reads the org
 * and writes nothing; without an org selected, the line validates the file,
 * which reaches none. SandForge never reads nor writes the file itself.
 * Nothing is drawn while the workspace holds none. The sentence names the
 * org as every page does; an org with no alias of its own is `<alias>` on
 * the line, which says how to give it one, never the username the registry
 * keeps for it.
 */
export const EnvFileTile: React.FC<EnvFileTileProps> = ({ org }) => {
  const { t } = useTranslation();
  const query = useBridgeQuery<ConfigEnvFilesResponse['payload']>('config:env-files', undefined, {
    responseType: 'config:env-files:response',
  });
  const [file] = query.data?.files ?? [];
  if (file === undefined) return null;
  const fileWords = file === 'sandforge.yaml' ? [] : ['--file', file];
  const alias = org !== undefined ? aliasWordOf(org) : undefined;
  const line = commandLineOf(
    alias !== undefined
      ? ['npx', 'sandforge', 'env', 'plan', '--org', alias, ...fileWords]
      : ['npx', 'sandforge', 'env', 'validate', ...fileWords],
  );
  const orgName = orgDisplayName(org);
  return (
    <BentoTile colSpan={1} rowSpan={1}>
      <div className="flex h-full flex-col gap-3" data-testid="env-file-tile">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
          <FileCode className="h-4 w-4 text-hue-indigo" aria-hidden="true" />
          {t('home.envFile.title')}
        </h3>
        <p className="text-xs text-text-primary" data-testid="env-file-tile-text">
          {org !== undefined
            ? t('home.envFile.plan', { file, org: orgName })
            : t('home.envFile.validate', { file })}
        </p>
        <code
          className="break-all rounded-sm bg-surface-1 px-2 py-1 font-mono text-xs text-text-primary"
          data-testid="env-file-tile-line"
        >
          {line}
        </code>
        {alias === ALIAS_PLACEHOLDER && (
          <p className="text-xs text-text-secondary" data-testid="env-file-tile-no-alias">
            {t('asCode.noAlias', { org: orgName })}
          </p>
        )}
        <AdminCopy
          text={line}
          testId="env-file-tile-copy"
          labelKey="home.envFile.copy"
          copiedKey="home.envFile.copied"
        />
      </div>
    </BentoTile>
  );
};
