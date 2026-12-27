import { useCallback, useEffect, useState } from 'react';
import type { OrgFailureFacts } from '@sandforge/shared';
import { useVSCodeApi } from '../../hooks/useVSCodeApi';
import { useOrgStore } from '../../stores/useOrgStore';

/** The kinds an org the launcher offers may be taken for: an empty org of the developer's own. */
const OFFERED_KINDS = ['scratch', 'developer'] as const;

/** An org of the Salesforce CLI that SandForge does not hold, as the extension tells it. */
export interface NewCliOrg {
  username: string;
  /** Its alias, else its Organization Id: never its username alone. */
  name: string;
  presumed: (typeof OFFERED_KINDS)[number];
}

/** How the launcher's import of one org ended, as the extension tells it. */
export interface CliOrgImported extends OrgFailureFacts {
  username: string;
  orgId?: string;
  filling?: boolean;
  error?: string;
  notNew?: true;
}

/** What the launcher says of the import it started. */
export type CliOrgImportState =
  | { username: string; name: string; state: 'importing' }
  | { username: string; name: string; state: 'failed'; reason: string; facts?: OrgFailureFacts }
  | { username: string; name: string; state: 'notFilled' };

/** The badge word of each kind, from the launcher's catalogue. */
export const NEW_CLI_ORG_KIND_KEYS: Record<NewCliOrg['presumed'], string> = {
  scratch: 'common.orgType.scratch',
  developer: 'common.orgType.developer',
};

/**
 * The orgs `sidebar:newCliOrgs` carries, each with the fields the launcher
 * reads; undefined when it is not one, the whole of it, so it keeps what it had.
 */
export function newCliOrgsOf(payload: unknown): NewCliOrg[] | undefined {
  const orgs = (payload as { orgs?: unknown } | null | undefined)?.orgs;
  if (!Array.isArray(orgs)) return undefined;
  const read: NewCliOrg[] = [];
  for (const org of orgs as unknown[]) {
    const { username, name, presumed } = (org ?? {}) as Record<string, unknown>;
    if (typeof username !== 'string' || username === '' || typeof name !== 'string') {
      return undefined;
    }
    if (!(OFFERED_KINDS as readonly unknown[]).includes(presumed)) return undefined;
    read.push({ username, name, presumed: presumed as NewCliOrg['presumed'] });
  }
  return read;
}

/** The answer `sidebar:cliOrgImported` carries, or undefined when it is not one. */
export function cliOrgImportedOf(payload: unknown): CliOrgImported | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const { username, orgId, filling, error, notNew } = payload as Record<string, unknown>;
  const { failure, leftOut } = payload as OrgFailureFacts;
  if (typeof username !== 'string' || username === '') return undefined;
  return {
    username,
    ...(typeof orgId === 'string' && orgId !== '' ? { orgId } : {}),
    ...(filling === true ? { filling: true } : {}),
    ...(typeof error === 'string' ? { error } : {}),
    ...(failure ? { failure } : {}),
    ...(Array.isArray(leftOut) ? { leftOut } : {}),
    ...(notNew === true ? { notNew: true as const } : {}),
  };
}

/** What {@link useNewCliOrgImport} gives the launcher. */
export interface NewCliOrgImport {
  /** The orgs of the CLI the extension told, newest written first. */
  orgs: NewCliOrg[];
  /** The import started from the launcher, until its answer is read; null when none. */
  importing: CliOrgImportState | null;
  /** Import `org` alone; the extension opens Seed on its fill. */
  start(org: NewCliOrg): void;
  /** The answer read: the launcher stops saying it. */
  dismiss(): void;
}

/**
 * The orgs of the Salesforce CLI the launcher may import and fill, and the
 * import of one of them, for the first card and the "New in your CLI" line
 * alike. Held once by the launcher: the card started an import, the org list
 * that came back registered the org and put the line in its place, and only
 * the line could still say it was imported and not filled.
 */
export function useNewCliOrgImport(): NewCliOrgImport {
  const vscodeApi = useVSCodeApi();
  const [orgs, setOrgs] = useState<NewCliOrg[]>([]);
  const [importing, setImporting] = useState<CliOrgImportState | null>(null);

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      // SECURITY: only messages from the VS Code webview host.
      if (event.origin && !event.origin.startsWith('vscode-webview://')) return;
      const msg = event.data as { type?: string; payload?: unknown } | null;
      if (msg?.type === 'sidebar:newCliOrgs') {
        const told = newCliOrgsOf(msg.payload);
        if (told) setOrgs(told);
      }
      if (msg?.type === 'sidebar:cliOrgImported') {
        const ended = cliOrgImportedOf(msg.payload);
        if (!ended) return;
        setImporting((current) => {
          if (current?.username !== ended.username) return current;
          if (ended.error !== undefined) {
            const { failure, leftOut } = ended;
            return {
              ...current,
              state: 'failed',
              reason: ended.error,
              ...(failure || leftOut ? { facts: { failure, leftOut } } : {}),
            };
          }
          if (ended.orgId !== undefined && !ended.filling) {
            return { ...current, state: 'notFilled' };
          }
          return null;
        });
        // The org imported is the one every surface is on now.
        if (ended.orgId !== undefined) useOrgStore.getState().selectOrg(ended.orgId);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const start = useCallback(
    (org: NewCliOrg): void => {
      setImporting({ username: org.username, name: org.name, state: 'importing' });
      vscodeApi.postMessage({ type: 'sidebar:importCliOrg', payload: { username: org.username } });
    },
    [vscodeApi],
  );
  const dismiss = useCallback(() => setImporting(null), []);

  return { orgs, importing, start, dismiss };
}

/**
 * The org the first card offers to import and fill: a scratch org first, made
 * to be filled, else a Developer Edition. The extension tells no Dev Hub.
 */
export function firstOrgToFill(orgs: readonly NewCliOrg[]): NewCliOrg | undefined {
  return orgs.find((org) => org.presumed === 'scratch') ?? orgs[0];
}
