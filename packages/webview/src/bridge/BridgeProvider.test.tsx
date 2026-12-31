import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, act, waitFor } from '@testing-library/react';
import { BridgeProvider } from './BridgeProvider';
import { sendBridgeMessage } from './sendBridgeMessage';
import { useBridgeMutation } from '../hooks/useBridgeMutation';
import { useOrgStore } from '../stores/useOrgStore';
import { useAppStore } from '../stores/useAppStore';
import { useNotificationStore } from '../stores/useNotificationStore';
import { loadNoticeWords } from './noticeWordsLoader';
import { useForgeViewStore } from '../stores/useForgeViewStore';
import i18n, { changeLanguageLazy } from '../i18n';
import { OrgSafetyTier } from '@sandforge/shared';
import type { OrgFailureFacts, OrgLeftOut, SalesforceOrg } from '@sandforge/shared';
import { answerCapturedLocaleRequests } from '../i18n/testing/mockLocaleBridge';

const mockPostMessage = vi.fn();

vi.mock('../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
  // Also consumed by the i18n module (language persistence boot + recovery).
  getVscodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

function fireMessage(data: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data }));
  });
}

function createTestOrg(id: string): SalesforceOrg {
  return {
    id,
    alias: `org-${id}`,
    username: `user@${id}.test`,
    instanceUrl: `https://${id}.salesforce.com`,
    orgId: `00D${id}`,
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#00ff00', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '59.0', edition: 'Developer' },
    status: 'connected',
    lastConnected: new Date().toISOString(),
    tags: [],
  };
}

describe('BridgeProvider', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useOrgStore.setState({ orgs: [], selectedOrgId: null, isConnecting: false });
    useAppStore.setState({ extensionReady: false, isLoading: false });
    useNotificationStore.setState({ notifications: [] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should send org:list and settings:get on mount', () => {
    render(
      <BridgeProvider>
        <div>child</div>
      </BridgeProvider>,
    );

    expect(mockPostMessage).toHaveBeenCalledTimes(3);
    // Outbound messages are enveloped — inspect envelope.payload.type.
    const calls = mockPostMessage.mock.calls.map(
      (c: unknown[]) => (c[0] as { payload: { type: string } }).payload.type,
    );
    expect(calls).toContain('org:list');
    expect(calls).toContain('settings:get');
    expect(calls).toContain('ai:status');
  });

  it('should update orgStore on org:list:response', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    const org = createTestOrg('1');
    fireMessage({
      id: 'ext-1',
      type: 'org:list:response',
      timestamp: Date.now(),
      payload: { orgs: [org] },
    });

    expect(useOrgStore.getState().orgs).toHaveLength(1);
    expect(useOrgStore.getState().orgs[0].id).toBe('1');
  });

  it('should update stores on state:sync', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-2',
      type: 'state:sync',
      timestamp: Date.now(),
      payload: {
        orgs: [createTestOrg('2')],
        extensionReady: true,
      },
    });

    expect(useOrgStore.getState().orgs).toHaveLength(1);
    expect(useAppStore.getState().extensionReady).toBe(true);
  });

  it('should add notification on notification message', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-3',
      type: 'notification',
      timestamp: Date.now(),
      payload: {
        level: 'info',
        title: 'Test',
        message: 'Hello',
      },
    });

    expect(useNotificationStore.getState().notifications).toHaveLength(1);
    expect(useNotificationStore.getState().notifications[0].title).toBe('Test');
  });

  it('follows the visibility VS Code gives the panel', () => {
    useAppStore.setState({ panelVisible: true });
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-vis-1',
      type: 'panel:visibility',
      timestamp: Date.now(),
      payload: { visible: false },
    });
    expect(useAppStore.getState().panelVisible).toBe(false);

    fireMessage({
      id: 'ext-vis-2',
      type: 'panel:visibility',
      timestamp: Date.now(),
      payload: { visible: true },
    });
    expect(useAppStore.getState().panelVisible).toBe(true);
  });

  it('keeps the actions a host notification carries', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    const actions = [{ label: 'Install', command: 'install', url: 'https://example.com' }];
    fireMessage({
      id: 'ext-actions',
      type: 'notification',
      timestamp: Date.now(),
      payload: { level: 'error', title: 'CLI', message: 'Missing', actions },
    });

    expect(useNotificationStore.getState().notifications[0].actions).toEqual(actions);
  });

  it('words a host notification by its code in the language of the page, and keeps the host’s words for a code it does not know', async () => {
    // Autopilot asked before its module loaded said so in English, in every
    // language, with no code a page could translate it by.
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    const notify = (id: string, code: string): void =>
      fireMessage({
        id,
        type: 'notification',
        timestamp: Date.now(),
        payload: {
          level: 'error',
          title: 'Autopilot',
          message: 'Autopilot module is not initialized.',
          code,
        },
      });

    notify('n-later', 'A_CODE_FROM_A_LATER_HOST');
    expect(useNotificationStore.getState().notifications[0].message).toBe(
      'Autopilot module is not initialized.',
    );

    const switched = changeLanguageLazy('fr');
    await act(async () => {
      await answerCapturedLocaleRequests(mockPostMessage);
      expect(await switched).toBe(true);
    });
    notify('n-fr', 'AUTOPILOT_NOT_READY');
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      title: 'Autopilot',
      message: expect.stringContaining("Autopilot n'est pas encore chargé"),
    });

    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says why a schedule failed, and a refusal that carries no code, in the language of the page', async () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    const switched = changeLanguageLazy('fr');
    await act(async () => {
      await answerCapturedLocaleRequests(mockPostMessage);
      expect(await switched).toBe(true);
    });
    const notify = (id: string, payload: Record<string, unknown>): void =>
      fireMessage({ id, type: 'notification', timestamp: Date.now(), payload });
    const shown = (): string[] =>
      useNotificationStore.getState().notifications.map(({ message }) => message);
    try {
      notify('n-schedule', {
        level: 'error',
        title: 'Sync schedule failed',
        message: 'Nightly: Scheduled sync cancelled (confirmation declined).',
        code: 'SYNC_SCHEDULE_FAILED',
        params: { name: 'Nightly' },
        said: ['Scheduled sync cancelled (confirmation declined).'],
      });
      // Its words are those of what a schedule runs: the toast waits for them.
      await waitFor(() => expect(shown()).toHaveLength(1));
      expect(useNotificationStore.getState().notifications[0]).toMatchObject({
        title: 'Planification Sync en échec',
        message:
          "Nightly : La synchronisation a été annulée à sa confirmation : rien n'a été écrit.",
      });

      notify('n-org', {
        level: 'error',
        title: 'Sync',
        message: 'The seed was cancelled before it wrote anything. Nothing was written.',
      });
      await waitFor(() => expect(shown()).toHaveLength(2));
      expect(shown().join()).toContain("Le seed a été annulé avant d'écrire quoi que ce soit.");

      notify('n-raw', { level: 'error', title: 'Sync', message: 'INVALID_LOGIN: bad password' });
      await waitFor(() => expect(shown()).toHaveLength(3));
      expect(shown()).toContain('INVALID_LOGIN: bad password');
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('words what a backup in slices, a rewind and an erasure notify in the language of the page', async () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    const said = (code: string, params: Record<string, string | number> = {}) => {
      fireMessage({
        id: `n-${code}`,
        type: 'notification',
        timestamp: Date.now(),
        payload: {
          level: 'warning',
          title: 'Backup',
          message: 'The host’s English.',
          code,
          params,
        },
      });
      const { title, message } = useNotificationStore.getState().notifications[0];
      return [title, message];
    };

    const switched = changeLanguageLazy('fr');
    await act(async () => {
      await answerCapturedLocaleRequests(mockPostMessage);
      expect(await switched).toBe(true);
    });
    const held = { count: 12000, formatted: 12000, slices: 3 };
    expect(said('BACKUP_CANCELLED', held)).toEqual([
      'Sauvegarde',
      `Vous avez arrêté la sauvegarde avant la fin. Ce qu'elle avait lu est gardé, listé comme ` +
        `partiel : ${(12000).toLocaleString('fr')} enregistrements, tranches prises : 3.`,
    ]);
    expect(
      said('BACKUP_READ_TOO_HEAVY', {
        object: 'Task',
        halved: 3,
        said: 'QUERY_TIMEOUT',
        count: 1,
        formatted: 1,
        slices: 1,
      })[1],
    ).toMatch(
      /^La sauvegarde s'est arrêtée : .+ une tranche de Task, .+ 3 fois \(QUERY_TIMEOUT\)\. .+ 1 enregistrement, .+ Baissez sandforge\.backup\.maxRecordsPerObject/,
    );
    expect(
      said('BACKUP_SLICE_NOT_TAKEN', { object: 'Task', said: 'ENOSPC', ...held })[1],
    ).toContain("la tranche suivante de Task n'a pas été prise (ENOSPC)");
    expect(
      said('BACKUP_TOO_MANY_ROWS', { object: 'Task', most: 2000, size: 100, ...held })[1],
    ).toContain('Augmentez sandforge.backup.maxRecordsPerObject');
    expect(said('MASKING_SET_MASKS_AGAIN', { set: 'set-1', count: 1, formatted: 1 })).toEqual([
      'Masquage arrêté',
      expect.stringContaining('« Reprendre » le masque de nouveau'),
    ]);
    expect(said('MASKING_SET_READS_AGAIN', { set: 'set-1', count: 2, formatted: 2 })[1]).toContain(
      "2 enregistrements qu'il doit relire",
    );
    expect(
      said('MASKING_SET_NEVER_READ', {
        set: 'set-1',
        object: 'Contact',
        count: 2,
        formatted: 2,
      })[1],
    ).toMatch(/^2 enregistrements Contact sont revenus de la corbeille/);
    expect(said('MASKING_STARTS_OVER')[1]).toContain('relancez-le');
    expect(said('DUPLICATE_SETS_WRITTEN', { count: 1, formatted: 1 })[0]).toBe('DataOps');
    expect(said('DUPLICATE_ITEMS_WRITTEN', { count: 2, formatted: 2 })[1]).toContain(
      'règles de duplication',
    );
    expect(said('DUPLICATES_UNREAD')[1]).toContain("n'a pas pu être lu");

    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('words the notification of a masking that left records by what it did, not by the host’s English', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    fireMessage({
      id: 'n-masking',
      type: 'notification',
      timestamp: Date.now(),
      payload: {
        level: 'warning',
        title: 'Anonymize',
        message: 'Anonymization partial: 298 masked, 1 rejected by the org — e.g. Name is required',
        maskingEnded: {
          why: 'ended',
          org: 'uat',
          masked: 298,
          nothingToMask: 1,
          left: [{ objectApiName: 'Contact', records: 1 }],
          refusal: { objectApiName: 'Contact', said: 'Name is required' },
        },
      },
    });
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      level: 'warning',
      title: 'DataOps',
      message:
        'The masking of uat ended. 298 records masked. 1 held nothing to mask. 1 keeps its ' +
        'original values (Contact 1). The org said, of Contact: Name is required.',
    });
  });

  it('words what a restore did in the language of the page, from what the extension counted', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    fireMessage({
      id: 'n-restore',
      type: 'notification',
      timestamp: Date.now(),
      payload: {
        level: 'error',
        title: 'Restore',
        message: 'Rollback failure: 0 restored, 2 rejected by the org — e.g. Name is required',
        restoreEnded: {
          org: 'uat',
          written: 0,
          unchanged: 0,
          failed: 2,
          refusal: { objectApiName: 'Contact', said: 'Name is required' },
          shortfall: [{ objectApiName: 'Contact', held: 2, of: 452, why: 'not_found' }],
          listed: true,
          notices: [
            { code: 'MASKING_STARTS_OVER', params: {} },
            { code: 'DUPLICATE_SETS_WRITTEN', params: { count: 1200, formatted: 1200 } },
          ],
        },
      },
    });
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      level: 'error',
      title: 'DataOps',
      message:
        'The restore of uat ended. 0 records written back. The org refused 2, which stay as ' +
        'they are. The org said, of Contact: Name is required. The backup had only part of the ' +
        'records of these objects, and the others stay as they are: Contact, 2 of the 452 it ' +
        'lists (the others are no longer on this machine). The Backups tab of DataOps says ' +
        'what is left as it was, or could not be read back, and why. A masking had stopped part ' +
        'way through these records, and where it had stopped is forgotten: run it again, and it ' +
        "masks every record. The org's duplicate rules wrote 1,200 duplicate record sets " +
        'meanwhile: they stay.',
    });
  });

  it('words the note that the first extraction made the Frozen dataset salt in the language of the page', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    fireMessage({
      id: 'n-salt',
      type: 'notification',
      timestamp: Date.now(),
      payload: {
        level: 'info',
        // The host's title, English whatever the language.
        title: 'Frozen dataset salt (host)',
        message: 'This first extraction made the salt (fingerprint 0123456789ab).',
        code: 'FROZEN_SALT_CREATED',
      },
    });

    const said = useNotificationStore.getState().notifications[0].message;
    expect(said).toContain('SandForge: Copy Frozen Dataset Salt');
    expect(said).toContain('SandForge: Use a Frozen Dataset Salt');
    // Its title too, in the interface language rather than the host's English.
    expect(useNotificationStore.getState().notifications[0].title).toBe(
      i18n.t('common.frozenSalt.createdTitle'),
    );
  });

  it('words the warning that the Frozen folder is in a home folder kept in git in the language of the page', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    fireMessage({
      id: 'n-sas',
      type: 'notification',
      timestamp: Date.now(),
      payload: {
        level: 'warning',
        title: 'Frozen Dataset folder (host)',
        message: 'Your home folder is kept in git (/home/dev) (host)',
        code: 'FROZEN_SAS_IN_HOME_REPOSITORY',
      },
    });

    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      title: i18n.t('common.frozenSas.homeVersionedTitle'),
      message: expect.stringContaining('Add .sandforge-sas/ to the .gitignore of your home folder'),
    });
  });

  it('words the warning that git may commit the folder of the runs in the language of the page', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    fireMessage({
      id: 'n-home',
      type: 'notification',
      timestamp: Date.now(),
      payload: {
        level: 'warning',
        title: 'Folder of the runs (host)',
        message: 'Git may commit what SandForge keeps in /home/dev/.sandforge (host)',
        code: 'HOME_IN_REPOSITORY',
      },
    });

    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      title: i18n.t('common.homeInGit.title'),
      message: expect.stringContaining('Add /.sandforge/ to the .gitignore of your home folder'),
    });
  });

  it('words the toast of an import that found no org in the language of the page', async () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    const switched = changeLanguageLazy('fr');
    await act(async () => {
      await answerCapturedLocaleRequests(mockPostMessage);
      expect(await switched).toBe(true);
    });

    fireMessage({
      id: 'n-no-cli-orgs',
      type: 'notification',
      timestamp: Date.now(),
      payload: {
        level: 'info',
        title: 'Import',
        message: 'The Salesforce CLI holds no connected org yet.',
        code: 'NO_CLI_ORGS',
      },
    });

    const toast = useNotificationStore.getState().notifications[0];
    expect(toast.message).toContain('Se connecter dans le navigateur');
    expect(toast.message).not.toContain('Salesforce CLI holds');

    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says that a Quick Sync starts, and what a Sync read in part, in the language of the page', async () => {
    // "Starting sync of 2 object(s)" over a page in French.
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    const toastOf = (code: string, params: Record<string, string | number>): string[] => {
      fireMessage({
        id: `n-${code}`,
        type: 'notification',
        timestamp: Date.now(),
        payload: { level: 'info', title: 'Sync', message: 'Host words', code, params },
      });
      const { title, message } = useNotificationStore.getState().notifications[0];
      return [title, message];
    };
    expect(toastOf('QUICK_SYNC_STARTING', { count: 1 })).toEqual([
      'Quick Sync',
      'Starting the sync of 1 object.',
    ]);

    const switched = changeLanguageLazy('fr');
    await act(async () => {
      await answerCapturedLocaleRequests(mockPostMessage);
      expect(await switched).toBe(true);
    });
    expect(toastOf('QUICK_SYNC_STARTING', { count: 2 })).toEqual([
      'Sync rapide',
      'Démarrage de la synchronisation de 2 objets.',
    ]);
    const [title, cut] = toastOf('SYNC_READ_CUT', { object: 'Account', count: 1000 });
    expect(title).toBe('Sync');
    expect(cut).toMatch(
      /^Account : la lecture de la source s'est arrêtée à 1\s000 enregistrements/,
    );
    expect(cut).toContain('relevez sandforge.sync.maxRecordsPerObject');
    // Past the most a run holds, there is nothing to raise.
    const [, most] = toastOf('SYNC_READ_CUT_AT_MOST', { object: 'Account', count: 50_000 });
    expect(most).not.toContain('sandforge.sync.maxRecordsPerObject');
    expect(most).toContain('un filtre sur CreatedDate');
    // And what a restore brought back, on whichever page it ends.
    const [restore, back] = toastOf('RECORDS_BROUGHT_BACK', { records: 1200 });
    expect(restore).toBe('Restauration');
    expect(back).toMatch(/rétablis depuis la corbeille : 1\s200\./);
    const [, atLeast] = toastOf('RECORDS_BROUGHT_BACK_AT_LEAST', { records: 2 });
    expect(atLeast).toContain('rétablis depuis la corbeille : au moins 2.');

    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says what became of an org import or a sign-in in the language of the page', async () => {
    // "Imported 3 org(s) from SF CLI." was the first toast of a new user, in
    // English whatever the language.
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    /** The title and the message of the toast one notification of the extension shows. */
    const toastOf = (
      code: string,
      params?: Record<string, string | number>,
      actions?: unknown[],
    ): string[] => {
      fireMessage({
        id: `n-${code}`,
        type: 'notification',
        timestamp: Date.now(),
        payload: {
          level: 'success',
          title: 'Host title',
          message: 'Host words',
          code,
          ...(params ? { params } : {}),
          ...(actions ? { actions } : {}),
        },
      });
      const toast = useNotificationStore.getState().notifications[0];
      return [toast.title, toast.message, ...(toast.actions ?? []).map((action) => action.label)];
    };
    expect(toastOf('ORGS_IMPORTED', { count: 1 })).toEqual([
      'Import',
      '1 org imported from the Salesforce CLI.',
    ]);

    const switched = changeLanguageLazy('fr');
    await act(async () => {
      await answerCapturedLocaleRequests(mockPostMessage);
      expect(await switched).toBe(true);
    });
    expect(toastOf('ORGS_IMPORTED', { count: 1 })[1]).toBe(
      '1 org importée depuis la Salesforce CLI.',
    );
    expect(toastOf('ORGS_IMPORTED', { count: 3 })[1]).toBe(
      '3 orgs importées depuis la Salesforce CLI.',
    );
    expect(toastOf('ORG_CONNECTED', { org: 'uat' })).toEqual([
      'Org connectée',
      'uat est connectée.',
    ]);
    expect(
      toastOf('SF_CLI_NOT_FOUND', undefined, [
        { label: 'Install the CLI', command: 'sf-cli-install', url: 'https://example.com' },
      ])[2],
    ).toBe('Installer la Salesforce CLI');
    // The alert of a limit over its threshold, by the limit it watches.
    expect(toastOf('alert-api-critical', { value: 92 })).toEqual([
      'Alerte',
      'Requêtes API quotidiennes : 92 % de la limite',
    ]);
    // What Salesforce or the CLI answered is theirs: the title alone is worded.
    await loadNoticeWords();
    expect(toastOf('ORG_IMPORT_FAILED')).toEqual(["Échec de l'import", 'Host words']);
    expect(toastOf('ORG_SIGN_IN_FAILED')).toEqual(['Échec de la connexion', 'Host words']);

    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says of each org an import left out why, and what brings it in, in the language of the page', async () => {
    // One sentence sent every org to log in again, the ones a slow CLI gave no
    // token for among them, and called each a scratch org past its date.
    // A notice in the host's words waits for these, fetched by the first one told.
    await loadNoticeWords();
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    const TOO_SLOW: OrgLeftOut = {
      org: 'uat',
      reason: {
        text: 'sf did not answer within 30 s — check the Salesforce CLI',
        code: 'cliTimedOut',
        params: { seconds: 30 },
      },
      next: 'importAgain',
    };
    const EXPIRED: OrgLeftOut = {
      org: 'feature-x',
      reason: {
        text: 'a scratch org that expired on 2026-12-01',
        code: 'scratchExpired',
        params: { date: '2026-12-01' },
      },
      next: 'createNew',
    };
    const messageOf = (code: string, facts: OrgFailureFacts): string => {
      fireMessage({
        id: `n-${code}`,
        type: 'notification',
        timestamp: Date.now(),
        payload: { level: 'warning', title: 'Host title', message: 'Host words', code, ...facts },
      });
      return useNotificationStore.getState().notifications[0].message;
    };

    expect(messageOf('ORGS_NOT_IMPORTED', { leftOut: [TOO_SLOW] })).toBe(
      'The Salesforce CLI gave no access token for uat (the CLI did not answer within 30 s). ' +
        'Import again; if it still fails, log in again, with the CLI or with Log in with your browser.',
    );
    expect(messageOf('ORGS_NOT_IMPORTED', { leftOut: [EXPIRED] })).toBe(
      'No longer there: feature-x (this scratch org expired on 2026-12-01). Salesforce deletes a ' +
        'scratch org when it expires, and no login brings it back. Create a new one, then import it.',
    );

    const switched = changeLanguageLazy('fr');
    await act(async () => {
      await answerCapturedLocaleRequests(mockPostMessage);
      expect(await switched).toBe(true);
    });
    expect(messageOf('ORGS_NOT_IMPORTED', { leftOut: [TOO_SLOW] })).toBe(
      "La Salesforce CLI n'a donné aucun jeton d'accès pour uat (la CLI n'a pas répondu en 30 s). " +
        "Relancez l'import ; s'il échoue encore, reconnectez-vous, avec la CLI ou par Se connecter dans le navigateur.",
    );
    expect(messageOf('ORGS_NOT_IMPORTED', { leftOut: [EXPIRED] })).toBe(
      "N'existe plus : feature-x (cette scratch org a expiré le 2026-12-01). Salesforce supprime une " +
        'scratch org à son expiration, et aucune connexion ne la ramène. Créez-en une nouvelle, puis importez-la.',
    );
    // A sign-in too: SandForge's own sentence is worded, an answer is not.
    expect(messageOf('ORG_SIGN_IN_FAILED', { failure: { code: 'deviceCodeExpired' } })).toBe(
      "Le code a expiré avant d'être approuvé. Relancez la connexion pour en obtenir un nouveau.",
    );
    expect(
      messageOf('ORG_UNREADABLE', { failure: { code: 'notAdded', reason: { text: 'No rows' } } }),
    ).toBe("La connexion a réussi, mais l'org n'a pas pu être ajoutée : No rows");
    expect(
      messageOf('ORG_UNREADABLE', {
        failure: { code: 'recordRefused', params: { org: 'uat' }, reason: { text: 'No rows' } },
      }),
    ).toMatch(
      /^uat n'a pas montré son enregistrement Organization \(No rows\) : .* pas été ajoutée\.$/,
    );
    expect(messageOf('ORG_SIGN_IN_FAILED', {})).toBe('Host words');

    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('should surface a bridge:error as an error notification', () => {
    // The broker drops the offending message, so nothing else will ever
    // report it — without this listener the sender just waits out a timeout.
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'bridge-err-1',
      type: 'bridge:error',
      timestamp: Date.now(),
      payload: { reason: 'invalid-payload', details: 'payload.orgId: Required' },
    });

    const notifications = useNotificationStore.getState().notifications;
    expect(notifications).toHaveLength(1);
    expect(notifications[0].level).toBe('error');
    expect(notifications[0].message).toBe(i18n.t('bridge.dropped.unreadable'));
  });

  it('tells a dropped request in the language of the page, not in the broker code', async () => {
    // The toast read "Bridge error" over "invalid-payload: payload: Expected
    // object", in English whatever the language picked.
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    const drop = (id: string, reason: string, details: string): void =>
      fireMessage({
        id,
        type: 'bridge:error',
        timestamp: Date.now(),
        payload: { reason, details },
      });

    drop('drop-1', 'invalid-payload', 'payload: Expected object');
    drop('drop-2', 'rate-limited', '"sync:run" was dropped');
    drop('drop-3', 'unhandled-type', 'no handler for "sync:new"');
    drop('drop-4', 'a-reason-from-a-later-broker', 'details');

    const told = useNotificationStore
      .getState()
      .notifications.map((n) => [n.title, n.message])
      .reverse();
    expect(told).toEqual([
      ['Request dropped', i18n.t('bridge.dropped.unreadable')],
      ['Request dropped', i18n.t('bridge.dropped.rateLimited')],
      ['Request dropped', i18n.t('bridge.dropped.unhandled')],
      ['Request dropped', i18n.t('bridge.dropped.other')],
    ]);
    expect(new Set(told.map(([, message]) => message)).size).toBe(4);
    for (const [, message] of told) {
      expect(message).not.toMatch(/invalid-payload|rate-limited|unhandled-type|Expected|"sync:/);
    }

    // French is a lazy locale: its bundle crosses the (mocked) bridge first.
    const switched = changeLanguageLazy('fr');
    await act(async () => {
      await answerCapturedLocaleRequests(mockPostMessage);
      expect(await switched).toBe(true);
    });
    drop('drop-5', 'invalid-payload', 'payload: Expected object');
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      title: 'Requête abandonnée',
      message: expect.stringContaining('canal de sortie'),
    });

    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('offers Reconnect once on an org that refused its session part way, beside the error of the run', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    useOrgStore.setState({ orgs: [createTestOrg('uat')] });
    const run = sendBridgeMessage('forge:execute');

    fireMessage({
      id: 'session-ended-1',
      type: 'notification',
      timestamp: Date.now(),
      payload: {
        level: 'warning',
        title: 'Session expired',
        message: 'The session with org-uat has expired. Reconnect it to go on.',
        code: 'ORG_SESSION_ENDED',
        params: { orgId: 'uat', org: 'org-uat' },
      },
    });
    fireMessage({
      id: 'forge-err-1',
      type: 'forge:execute:error',
      timestamp: Date.now(),
      correlationId: run,
      payload: { message: 'stopped', code: 'UNKNOWN', orgId: 'uat', sessionEnded: true },
    });

    const { notifications } = useNotificationStore.getState();
    expect(notifications.map(({ message }) => message)).toEqual([
      i18n.t('bridge.sessionExpired.message', { org: 'org-uat' }),
    ]);
    act(() => notifications[0].actions?.[0].onAction?.());
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'orgs',
      reconnectOrgId: 'uat',
    });
  });

  it('offers Reconnect for a page that listens to its own errors, whose run found the session ended', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'forge-err-2',
      type: 'forge:execute:error',
      timestamp: Date.now(),
      correlationId: sendBridgeMessage('forge:execute'),
      payload: { message: 'expired', code: 'ORG_AUTH_EXPIRED', orgId: 'uat', sessionEnded: true },
    });

    expect(
      useNotificationStore.getState().notifications.map(({ reconnectOrgId }) => reconnectOrgId),
    ).toEqual(['uat']);
  });

  it('leaves a bridge:error that answers a request to the panel that made it', () => {
    // bridge:error reaches every open panel. A refusal carrying a
    // correlationId the panel never sent belongs to another panel, so it
    // raises nothing here; the panel that sent it raises it once.
    render(
      <>
        <BridgeProvider>
          <div />
        </BridgeProvider>
        <BridgeProvider>
          <div />
        </BridgeProvider>
      </>,
    );

    fireMessage({
      id: 'bridge-err-correlated',
      type: 'bridge:error',
      timestamp: Date.now(),
      correlationId: 'req-1',
      payload: { reason: 'invalid-payload', details: 'payload.config.mode: Required' },
    });

    expect(useNotificationStore.getState().notifications).toHaveLength(0);

    // An uncorrelated one answers nobody, so it is still raised here — once
    // per mounted panel, since no panel owns it.
    fireMessage({
      id: 'bridge-err-broadcast',
      type: 'bridge:error',
      timestamp: Date.now(),
      payload: { reason: 'invalid-payload', details: 'payload: Expected object' },
    });

    expect(useNotificationStore.getState().notifications).toHaveLength(2);
  });

  it('raises a refusal of a request this panel sent from outside a request hook', () => {
    // Stores and fire-and-forget senders have no hook to show a refusal in;
    // leaving every correlated bridge:error to the hooks showed theirs nowhere.
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    const id = sendBridgeMessage('sync:schedule:list');

    fireMessage({
      id: 'bridge-err-unclaimed',
      type: 'bridge:error',
      timestamp: Date.now(),
      correlationId: id,
      payload: { reason: 'invalid-payload', details: 'payload: Expected object' },
    });

    const notifications = useNotificationStore.getState().notifications;
    expect(notifications).toHaveLength(1);
    expect(notifications[0].message).toBe(i18n.t('bridge.dropped.unreadable'));
  });

  it('raises a refusal of a request made through a request hook once, and sets the hook error', () => {
    // Many screens never render their hook's error, so the panel that sent
    // the request still raises the refusal.
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );
    const { result } = renderHook(() =>
      useBridgeMutation('sync:config:save', { responseType: 'sync:config:save:response' }),
    );
    mockPostMessage.mockClear();
    act(() => {
      result.current.mutate({ config: {} });
    });
    const sent = mockPostMessage.mock.calls[0][0] as { payload: { id: string } };

    fireMessage({
      id: 'bridge-err-claimed',
      type: 'bridge:error',
      timestamp: Date.now(),
      correlationId: sent.payload.id,
      payload: { reason: 'invalid-payload', details: 'payload.config.id: Required' },
    });

    expect(useNotificationStore.getState().notifications).toHaveLength(1);
    expect(result.current.error).toBe(i18n.t('bridge.rejected'));
  });

  it('should set loading on operation:started and clear on operation:completed', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-4',
      type: 'operation:started',
      timestamp: Date.now(),
      payload: { operationId: 'op-1', module: 'seed', description: 'test' },
    });

    expect(useAppStore.getState().isLoading).toBe(true);

    fireMessage({
      id: 'ext-5',
      type: 'operation:completed',
      timestamp: Date.now(),
      payload: { operationId: 'op-1', result: {} },
    });

    expect(useAppStore.getState().isLoading).toBe(false);
  });

  it('should render children', () => {
    const { getByText } = render(
      <BridgeProvider>
        <span>content</span>
      </BridgeProvider>,
    );

    expect(getByText('content')).toBeDefined();
  });

  it('should auto-select first connected org when none selected', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    const org1 = { ...createTestOrg('1'), status: 'expired' as const };
    const org2 = createTestOrg('2');

    fireMessage({
      id: 'ext-auto-1',
      type: 'org:list:response',
      timestamp: Date.now(),
      payload: { orgs: [org1, org2] },
    });

    expect(useOrgStore.getState().selectedOrgId).toBe('2');
  });

  it('should not auto-select when an org is already selected', () => {
    useOrgStore.setState({ selectedOrgId: '1' });

    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-auto-2',
      type: 'org:list:response',
      timestamp: Date.now(),
      payload: { orgs: [createTestOrg('1'), createTestOrg('2')] },
    });

    expect(useOrgStore.getState().selectedOrgId).toBe('1');
  });

  describe('the org a page opens on', () => {
    /** The registered orgs, the first connected one never the one chosen. */
    const FIRST = createTestOrg('first');
    const CHOSEN = createTestOrg('chosen');
    const list = (payload: Record<string, unknown>): void =>
      fireMessage({ id: 'list', type: 'org:list:response', timestamp: Date.now(), payload });
    const state = (payload: Record<string, unknown>): void =>
      fireMessage({ id: 'state', type: 'state:sync', timestamp: Date.now(), payload });
    const opened = (): string | null => useOrgStore.getState().selectedOrgId;
    const open = (): void => {
      render(
        <BridgeProvider>
          <div />
        </BridgeProvider>,
      );
    };

    it('is the org chosen in SandForge, not the first of the list, when the list answers first', () => {
      open();
      list({ orgs: [FIRST, CHOSEN], selectedOrgId: 'chosen' });
      expect(opened()).toBe('chosen');
      state({ orgs: [FIRST, CHOSEN], extensionReady: true, selectedOrgId: 'chosen' });
      expect(opened()).toBe('chosen');
    });

    it('is the org chosen when the state answers first', () => {
      open();
      state({ orgs: [FIRST, CHOSEN], extensionReady: true, selectedOrgId: 'chosen' });
      expect(opened()).toBe('chosen');
      list({ orgs: [FIRST, CHOSEN], selectedOrgId: 'chosen' });
      expect(opened()).toBe('chosen');
    });

    it('becomes the org chosen when the first of the list was taken for want of one', () => {
      open();
      list({ orgs: [FIRST, CHOSEN], selectedOrgId: null });
      expect(opened()).toBe('first');
      state({ orgs: [FIRST, CHOSEN], selectedOrgId: 'chosen' });
      expect(opened()).toBe('chosen');
    });

    it('stays the org picked on the page while the extension still answers with the one before', () => {
      open();
      list({ orgs: [FIRST, CHOSEN], selectedOrgId: 'first' });
      act(() => useOrgStore.getState().selectOrg('chosen'));
      state({ orgs: [FIRST, CHOSEN], selectedOrgId: 'first' });
      list({ orgs: [FIRST, CHOSEN], selectedOrgId: 'first' });
      expect(opened()).toBe('chosen');
    });

    it.each(['expired', 'error', 'refreshing'] as const)(
      'is the org chosen whose status is %s, never another in its place',
      (status) => {
        open();
        list({ orgs: [FIRST, { ...CHOSEN, status }], selectedOrgId: 'chosen' });
        expect(opened()).toBe('chosen');
      },
    );

    it('is the scratch org chosen, past its date, and never one past its date for want of a choice', () => {
      const pastItsDate: SalesforceOrg = {
        ...CHOSEN,
        orgType: 'Scratch',
        metadata: { ...CHOSEN.metadata, expirationDate: '2020-01-31' },
      };
      open();
      list({ orgs: [pastItsDate, FIRST], selectedOrgId: null });
      expect(opened()).toBe('first');
      list({ orgs: [{ ...pastItsDate, status: 'expired' }, FIRST], selectedOrgId: 'chosen' });
      expect(opened()).toBe('chosen');
    });

    it('is none once the org chosen was removed, rather than one nobody chose', () => {
      open();
      list({ orgs: [FIRST, CHOSEN], selectedOrgId: 'chosen' });
      state({ orgs: [FIRST], selectedOrgId: 'chosen' });
      expect(opened()).toBeNull();
      list({ orgs: [FIRST], selectedOrgId: 'chosen' });
      expect(opened()).toBeNull();
      // Registered again, it is the org chosen still.
      list({ orgs: [FIRST, CHOSEN], selectedOrgId: 'chosen' });
      expect(opened()).toBe('chosen');
    });

    it('is the first connected of an import into an empty list', () => {
      open();
      list({ orgs: [CHOSEN], selectedOrgId: 'chosen' });
      list({ orgs: [], selectedOrgId: null });
      expect(opened()).toBeNull();
      list({ orgs: [{ ...CHOSEN, status: 'expired' }, FIRST], selectedOrgId: null });
      expect(opened()).toBe('first');
    });
  });

  it('should clear a stale selection to null when no org remains', () => {
    useOrgStore.setState({ selectedOrgId: 'ghost-org' });

    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-stale-2',
      type: 'org:list:response',
      timestamp: Date.now(),
      payload: { orgs: [] },
    });

    expect(useOrgStore.getState().selectedOrgId).toBeNull();
  });

  it('should not auto-select when no connected orgs exist', () => {
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    const expired = { ...createTestOrg('1'), status: 'expired' as const };

    fireMessage({
      id: 'ext-auto-3',
      type: 'org:list:response',
      timestamp: Date.now(),
      payload: { orgs: [expired] },
    });

    expect(useOrgStore.getState().selectedOrgId).toBeNull();
  });

  it('should recover the language from the settings blob when the webview state has none', async () => {
    // The mocked getState() returns undefined → no persisted language, so the
    // blob value must be adopted (and re-persisted by the i18n module).
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-settings-lang',
      type: 'settings:response',
      timestamp: Date.now(),
      // Current blob layout: the whole settings object under the 'settings' key.
      payload: { settings: { settings: { language: 'de' } } },
    });

    // 'de' is a lazy locale: its bundle crosses the (mocked) bridge as an
    // `i18n:locale` request — answer it, then the language flips.
    await waitFor(() =>
      expect(
        mockPostMessage.mock.calls.some(
          (call) =>
            (call[0] as { payload?: { type?: string } } | undefined)?.payload?.type ===
            'i18n:locale',
        ),
      ).toBe(true),
    );
    await answerCapturedLocaleRequests(mockPostMessage);
    await waitFor(() => expect(i18n.language).toBe('de'));

    // Restore the shared i18n instance for the rest of the suite.
    await i18n.changeLanguage('en');
  });

  it('opens the page a command named, with what it was asked to start', () => {
    useAppStore.setState({ currentRoute: 'home', navigationIntent: null });
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-intent-1',
      type: 'navigation:intent',
      timestamp: Date.now(),
      payload: { route: 'orgs', orgAction: 'import-cli' },
    });

    expect(useAppStore.getState().currentRoute).toBe('orgs');
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'orgs',
      orgAction: 'import-cli',
    });
  });

  it("opens Organizations on the Reconnect of the org the launcher's hero named", () => {
    useAppStore.setState({ currentRoute: 'home', navigationIntent: null });
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'intent-reconnect',
      type: 'navigation:intent',
      timestamp: Date.now(),
      payload: { route: 'orgs', reconnectOrgId: 'org-dev' },
    });

    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'orgs',
      reconnectOrgId: 'org-dev',
    });
  });

  it("opens Seed on the fill of the org the launcher's hero named", () => {
    useAppStore.setState({ currentRoute: 'home', navigationIntent: null });
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-intent-fill',
      type: 'navigation:intent',
      timestamp: Date.now(),
      payload: { route: 'seed', seedMode: 'fill', targetOrgId: 'org-dev' },
    });

    expect(useAppStore.getState().currentRoute).toBe('seed');
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'seed',
      seedMode: 'fill',
      targetOrgId: 'org-dev',
    });
  });

  it("opens Seed on the fill again the launcher's line of state named", () => {
    useAppStore.setState({ currentRoute: 'home', navigationIntent: null });
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-intent-fill-again',
      type: 'navigation:intent',
      timestamp: Date.now(),
      payload: { route: 'seed', seedMode: 'fill', targetOrgId: 'org-dev', fillAgain: true },
    });

    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'seed',
      seedMode: 'fill',
      targetOrgId: 'org-dev',
      fillAgain: true,
    });
  });

  it('takes no fill that names no org', () => {
    useAppStore.setState({ currentRoute: 'home', navigationIntent: null });
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-intent-fill-2',
      type: 'navigation:intent',
      timestamp: Date.now(),
      payload: { route: 'seed', seedMode: 'fill' },
    });

    expect(useAppStore.getState().currentRoute).toBe('seed');
    expect(useAppStore.getState().navigationIntent).toEqual({ route: 'seed' });
  });

  it('goes back to the page of the panel with nothing to start, whatever a link had left to open', () => {
    // An empty start is a start for Seed: it hid the template a link had named
    // while no org was connected, on the way back from Organizations.
    useAppStore.setState({
      currentRoute: 'orgs',
      navigationIntent: { route: 'orgs' },
      linkedSeedTemplateId: 'prebuilt-service-cloud-starter',
    });
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-intent-back',
      type: 'navigation:intent',
      timestamp: Date.now(),
      payload: { route: 'seed' },
    });

    expect(useAppStore.getState().currentRoute).toBe('seed');
    expect(useAppStore.getState().navigationIntent).toBeNull();
    expect(useAppStore.getState().linkedSeedTemplateId).toBe('prebuilt-service-cloud-starter');
    useAppStore.setState({ linkedSeedTemplateId: undefined });
  });

  it('opens Seed on the part the launcher named: its test data for an Agentforce agent', () => {
    useAppStore.setState({ currentRoute: 'home', navigationIntent: null });
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-intent-3',
      type: 'navigation:intent',
      timestamp: Date.now(),
      payload: { route: 'seed', seedSection: 'scenario' },
    });

    expect(useAppStore.getState().currentRoute).toBe('seed');
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'seed',
      seedSection: 'scenario',
    });
  });

  it('opens Seed on the template a link names, and on no org the message would add', () => {
    useAppStore.setState({ currentRoute: 'seed', navigationIntent: null });
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-intent-link',
      type: 'navigation:intent',
      timestamp: Date.now(),
      payload: {
        route: 'seed',
        fromLink: true,
        seedTemplateId: 'prebuilt-service-cloud-starter',
        targetOrgId: 'org-dev',
      },
    });

    expect(useAppStore.getState().currentRoute).toBe('seed');
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'seed',
      seedMode: 'quick-seed',
      seedTemplateId: 'prebuilt-service-cloud-starter',
    });
  });

  it("opens What's New with the version last opened, which it lists the releases after", () => {
    useAppStore.setState({ showWhatsNew: false, whatsNewVersion: '', whatsNewSince: '' });
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-whatsnew-1',
      type: 'whats-new:show',
      timestamp: Date.now(),
      payload: { version: '1.70.0', since: '1.68.0' },
    });

    expect(useAppStore.getState().showWhatsNew).toBe(true);
    expect(useAppStore.getState().whatsNewVersion).toBe('1.70.0');
    expect(useAppStore.getState().whatsNewSince).toBe('1.68.0');
  });

  it('ignores an intent for a page the panel cannot mount', () => {
    useAppStore.setState({ currentRoute: 'home', navigationIntent: null });
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-intent-2',
      type: 'navigation:intent',
      timestamp: Date.now(),
      payload: { route: 'nowhere', orgAction: 'import-cli' },
    });

    expect(useAppStore.getState().currentRoute).toBe('home');
    expect(useAppStore.getState().navigationIntent).toBeNull();
  });

  it('takes the Forge graph view from each settings answer, the pushed one too', () => {
    useForgeViewStore.setState({ setting: 'auto', choice: null });
    render(
      <BridgeProvider>
        <div />
      </BridgeProvider>,
    );

    fireMessage({
      id: 'ext-settings-1',
      type: 'settings:response',
      correlationId: 'wv-settings-get',
      timestamp: Date.now(),
      payload: { settings: {}, forgeGraphView: 'table' },
    });
    expect(useForgeViewStore.getState().setting).toBe('table');

    // Sent again, with no request behind it, when the setting changes.
    fireMessage({
      id: 'ext-settings-2',
      type: 'settings:response',
      timestamp: Date.now(),
      payload: { settings: {}, forgeGraphView: 'graph' },
    });
    expect(useForgeViewStore.getState().setting).toBe('graph');
  });

  /**
   * One failure must cost one resolution.
   *
   * `operation:failed` is broadcast by the broker to every open SandForge
   * panel, and each panel mounts its own BridgeProvider. A provider that asks
   * the model about the failure it just received turns one failed operation
   * into one request, one org error text sent out and one toast *per open
   * panel*. Mounting several providers over the same window models that
   * fan-out: they all receive the single dispatched message, exactly as
   * separate panels would.
   */
  it('should not ask the assistant about a failure it merely received', () => {
    useAppStore.setState({ aiAvailable: true });

    render(
      <>
        <BridgeProvider>
          <div />
        </BridgeProvider>
        <BridgeProvider>
          <div />
        </BridgeProvider>
        <BridgeProvider>
          <div />
        </BridgeProvider>
      </>,
    );

    // Only the mount-time requests have gone out so far; anything counted
    // after this point was sent because of the failure.
    mockPostMessage.mockClear();

    fireMessage({
      id: 'ext-op-failed',
      type: 'operation:failed',
      timestamp: Date.now(),
      payload: {
        operationId: 'op-42',
        error: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Amount must be positive',
        retryable: false,
      },
    });

    // The extension resolves the failure once, where it is raised: a panel
    // sends nothing at all on receiving one.
    expect(mockPostMessage).not.toHaveBeenCalled();
    expect(useAppStore.getState().isLoading).toBe(false);
  });

  describe('AI availability', () => {
    it('follows the availability the host pushes, on and then off', () => {
      render(
        <BridgeProvider>
          <div />
        </BridgeProvider>,
      );

      // The host pushes availability on its own when a setting changes — no
      // request is behind it, so the message carries no correlationId.
      fireMessage({
        id: 'ai-status-1',
        type: 'ai:status:response',
        timestamp: Date.now(),
        payload: { enabled: true, provider: 'anthropic', model: 'm' },
      });
      expect(useAppStore.getState().aiAvailable).toBe(true);

      fireMessage({
        id: 'ai-status-2',
        type: 'ai:status:response',
        timestamp: Date.now(),
        payload: { enabled: false, provider: 'none', model: '' },
      });
      expect(useAppStore.getState().aiAvailable).toBe(false);
    });
  });
});
