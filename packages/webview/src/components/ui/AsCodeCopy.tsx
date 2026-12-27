import React from 'react';
import { useTranslation } from 'react-i18next';
import { AdminCopy } from './AdminCopy';

/** Props of {@link AsCodeCopy}. */
export interface AsCodeCopyProps {
  /** The line that runs it again from a terminal: `npx sandforge <tool> --dry-run …`. */
  line: string;
  /** The resource of `sandforge.yaml` it is, as YAML; absent where no resource says it. */
  yaml?: string;
  /** What the test ids begin with. */
  testId: string;
  /** What the line and the resource read beside them, said under the buttons. */
  note?: string;
  /**
   * The names of the orgs the line names `<alias>`, as a page names them:
   * those with no alias of their own (`aliasWordOf`), each told how to get one.
   */
  unaliased?: readonly string[];
}

/**
 * A run of the panel as code: the line that runs it again from a terminal,
 * shown and copied, and the resource of `sandforge.yaml` it is, copied.
 *
 * What a person built in the panel had to be written again by hand for a
 * team or a CI job to run it. The line starts as a dry run and names the
 * orgs by their aliases; the resource names an org by its role, its alias
 * read from the environment. Both go to the clipboard alone: SandForge never
 * writes the project's `sandforge.yaml`, which its team edits. An org with no
 * alias of its own is `<alias>` on the line, shown and copied alike, and the
 * line says how to give it one: never the username the registry keeps for it.
 *
 * Its words are in `asCode`, a namespace each page that draws it loads.
 */
export const AsCodeCopy: React.FC<AsCodeCopyProps> = ({ line, yaml, testId, note, unaliased }) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid={testId}>
      <code
        className="break-all rounded-sm bg-surface-1 px-2 py-1 font-mono text-text-primary"
        data-testid={`${testId}-text`}
      >
        {line}
      </code>
      <div className="flex flex-wrap items-center gap-2">
        <AdminCopy
          text={line}
          testId={`${testId}-line`}
          labelKey="asCode.copyLine"
          copiedKey="asCode.copied"
        />
        {yaml !== undefined && (
          <AdminCopy
            text={yaml}
            testId={`${testId}-yaml`}
            labelKey="asCode.copyYaml"
            copiedKey="asCode.copied"
          />
        )}
      </div>
      <p className="text-text-secondary" data-testid={`${testId}-hint`}>
        {t('asCode.hint')}
        {yaml !== undefined ? ` ${t('asCode.yamlHint')}` : ''}
        {note ? ` ${note}` : ''}
      </p>
      {unaliased && unaliased.length > 0 && (
        <p className="text-text-secondary" data-testid={`${testId}-no-alias`}>
          {unaliased.map((org) => t('asCode.noAlias', { org })).join(' ')}
        </p>
      )}
    </div>
  );
};
