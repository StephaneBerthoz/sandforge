import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, act, within } from '@testing-library/react';
import type {
  BaseMessage,
  ForgeSweepListing,
  ForgeTargetAutomation,
  RewoundMark,
  SalesforceOrg,
  SyncRemovalResult,
  SyncRunRemovalInfo,
} from '@sandforge/shared';
import { actNote } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';

const mockPostMessage = vi.fn();

/** Stable identity so useSendMessage's useCallback does not re-fire. */
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { SyncRunRemoval } from './SyncRunRemoval';
import { useOrgStore } from '../../stores/useOrgStore';
import { confirmFromTheKeyboard, keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { useRunDeletionStore } from '../../stores/useRunDeletionStore';

const DEV = {
  id: 'org-dev',
  alias: 'DEV-SANDBOX',
  status: 'connected',
} as unknown as SalesforceOrg;

/** A run that created a file and two accounts in the sandbox. */
const KEPT: SyncRunRemovalInfo = {
  runId: 'run-1',
  configId: 'cfg-1',
  configName: 'Accounts',
  sourceOrgId: 'org-source',
  targetOrgId: 'org-dev',
  startedAt: '2026-10-14T08:00:00.000Z',
  endedAt: '2026-10-14T08:01:00.000Z',
  created: 3,
  left: [
    { objectApiName: 'ContentDocument', count: 1 },
    { objectApiName: 'Account', count: 2 },
  ],
};

const DONE: SyncRemovalResult = {
  runId: 'run-1',
  status: 'success',
  includeChanged: false,
  finishedAt: '2026-10-14T09:00:00.000Z',
  readWhole: ['Account'],
  filesForgotten: 1,
  objects: [
    {
      objectApiName: 'ContentDocument',
      planned: 1,
      deleted: 1,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: 0,
      refused: 0,
      heldBy: [],
      unchecked: [],
      reasons: [],
    },
    {
      objectApiName: 'Account',
      planned: 2,
      deleted: 2,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: 0,
      refused: 0,
      heldBy: [],
      unchecked: [],
      reasons: [],
    },
  ],
};

/** A removal that took what the run left, once. */
const REMOVED = {
  removedAt: '2026-10-14T09:00:00.000Z',
  deleted: 3,
  alreadyGone: 0,
  kept: 0,
  refused: 0,
} as SyncRunRemovalInfo['removed'] & object;

/** Every message of `type` the card sent through the bridge. */
function sentAll(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
  return mockPostMessage.mock.calls
    .map(
      (call) =>
        (call[0] as { payload: BaseMessage & { payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type);
}

/** Answer the last `requestType` the card sent, correlated to it as the extension does. */
function answer(requestType: string, type: string, payload: unknown): void {
  const request = sentAll(requestType).pop();
  if (!request) throw new Error(`no '${requestType}' was sent`);
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `resp-${type}`,
          type,
          timestamp: Date.now(),
          correlationId: request.id,
          payload,
        },
      }),
    );
  });
}

function confirmRemoval(options: { includeChanged?: boolean } = {}): void {
  fireEvent.click(screen.getByTestId('sync-removal-remove'));
  if (options.includeChanged) fireEvent.click(screen.getByTestId('sync-removal-include-changed'));
  fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
  fireEvent.click(screen.getByTestId('danger-confirm-btn'));
}

describe('SyncRunRemoval', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useOrgStore.setState({ orgs: [DEV] });
  });

  it('says in the confirmation how many records come back in clear behind a masking left stopped, read again as changed records are included', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        overwritten: 2,
        putBack: [{ objectApiName: 'Contact', count: 2 }],
        bringBack: [{ objectApiName: 'Account', count: 1 }],
      },
    });
    expect(sentAll('sync:remove:maskings')).toEqual([]);
    fireEvent.click(screen.getByTestId('sync-removal-remove'));

    expect(sentAll('sync:remove:maskings').pop()?.payload).toEqual({
      runId: 'run-1',
      includeChanged: false,
    });
    expect(screen.getByTestId('sync-removal-maskings-reading')).toBeTruthy();
    answer('sync:remove:maskings', 'sync:remove:maskings:response', {
      runId: 'run-1',
      maskings: { inClear: [{ objectApiName: 'Contact', records: 3, along: 2 }], forgotten: true },
    });
    const said = screen.getByTestId('sync-removal-maskings').textContent;
    expect(said).toContain('Contact: up to 3 records come back in clear');
    expect(said).toContain('2 of them come back with the record they hang from');
    expect(said).toContain('Where that masking stopped is then forgotten');

    // Another answer is another count: the first one goes until it comes.
    fireEvent.click(screen.getByTestId('sync-removal-include-changed'));
    expect(screen.queryByTestId('sync-removal-maskings')).toBeNull();
    expect(sentAll('sync:remove:maskings').pop()?.payload).toEqual({
      runId: 'run-1',
      includeChanged: true,
    });
    answer('sync:remove:maskings', 'sync:remove:maskings:response', { runId: 'run-1' });
    expect(screen.queryByTestId('sync-removal-maskings')).toBeNull();
    expect(screen.queryByTestId('sync-removal-maskings-reading')).toBeNull();
  });

  it('asks nothing of the maskings for a run that only created records', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    fireEvent.click(screen.getByTestId('sync-removal-remove'));

    expect(sentAll('sync:remove:maskings')).toEqual([]);
  });

  it('asks what the run kept, by its id, and says what it created and where', () => {
    render(<SyncRunRemoval runId="run-1" />);
    expect(sentAll('sync:removal:info').pop()?.payload).toEqual({ runId: 'run-1' });

    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });

    expect(screen.getByTestId('sync-removal-created').textContent).toBe(
      '3 records and files created in DEV-SANDBOX',
    );
    expect(screen.getByTestId('sync-removal-remove').textContent).toBe(
      'Delete what this run created',
    );
  });

  it('names the org and what goes per object, files first, before anything leaves', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });

    fireEvent.click(screen.getByTestId('sync-removal-remove'));

    expect(screen.getByTestId('danger-title').textContent).toBe(
      'Delete what this run created from DEV-SANDBOX',
    );
    expect(screen.getByRole('dialog').textContent).toContain(
      'The records it updated were in DEV-SANDBOX before and keep their new values.',
    );
    expect(
      within(screen.getByTestId('forge-removal-plan'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['ContentDocument: 1 file', 'Account: 2 records']);
    expect(sentAll('sync:remove')).toEqual([]);
  });

  it('says what the removal noted beside its counts', async () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    confirmRemoval();
    const untold =
      'The configuration could not be told what this removal deleted (EACCES): run it full next time.';
    answer('sync:remove', 'sync:remove:response', {
      result: { ...DONE, notices: [actNote(untold)] },
      operationId: 'req',
    });
    expect((await screen.findByTestId('sync-removal-notes')).textContent).toBe(
      `Also noted${untold}`,
    );
  });

  it('offers the removal of a run stopped during its first call, which left nothing named, its sweep ticked', () => {
    // Stopped during its first call that creates: nothing of it is named but
    // the call. With no button, the next run of its configuration stayed
    // refused for the call, and nothing settled it.
    const callOnly: SyncRunRemovalInfo = {
      ...KEPT,
      created: 0,
      left: [],
      inFlight: { objectApiName: 'Account', rows: 2 },
    };
    delete (callOnly as { endedAt?: string }).endedAt;
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: callOnly });

    fireEvent.click(screen.getByTestId('sync-removal-remove'));

    expect((screen.getByTestId('sync-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
    const said = screen.getByRole('dialog').textContent;
    expect(said).toContain(
      'Deletes from DEV-SANDBOX only what the sweep below lists: what the call wrote, and what ' +
        "the org's automation created for it. It goes to its recycle bin.",
    );
    expect(said).not.toContain('Deletes from DEV-SANDBOX the records this run created');
    expect(sentAll('sync:remove:sweep').pop()?.payload).toEqual({ runId: 'run-1' });
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('sync:remove').pop()?.payload).toEqual({ runId: 'run-1', sweep: true });
  });

  it('says, for a run into a production org that names its call alone, the refusal and the command line that lists and settles it, offering no removal', () => {
    // Offered the removal, the run's one write was its sweep, which
    // Production Guard refused: the card then said to delete by hand in
    // production, and the next run stayed refused.
    const callOnly: SyncRunRemovalInfo = {
      ...KEPT,
      created: 0,
      left: [],
      // Its date, which the host always sends: the list is given all the same.
      inFlight: { objectApiName: 'Invoice__c', rows: 2, at: '2026-10-14T08:00:06.000Z' },
      runFile: '/home/someone/storage/sync-runs/run-1.ndjson',
      refusal: {
        code: 'GUARD_BLOCKED',
        message: 'Deleting records is not allowed in the production org org-dev.',
      },
    };
    delete (callOnly as { endedAt?: string }).endedAt;
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: callOnly });

    const refused = screen.getByTestId('sync-removal-refused').textContent ?? '';
    expect(refused).toContain('Production Guard allows no delete in DEV-SANDBOX');
    const call = screen.getByTestId('sync-removal-call-production').textContent ?? '';
    expect(call).toContain(
      'The call of 2 Invoice__c rows the run stopped during stays named, and the next run of ' +
        'its configuration is refused for it: no sweep deletes in DEV-SANDBOX, a production org.',
    );
    expect(call).toContain(
      'sandforge sync --remove /home/someone/storage/sync-runs/run-1.ndjson --target ' +
        'DEV-SANDBOX --sweep-list',
    );
    expect(call).not.toContain('--accept-unread-call');
    // What it lists holds the user's work by hand too: to check before deleting.
    expect(call).toContain(
      "What it lists, that user's own work by hand among it, is yours to check, then to " +
        'delete in DEV-SANDBOX itself if the call wrote it:',
    );
    expect(screen.queryByTestId('sync-removal-remove')).toBeNull();
    // Its file names nothing it created: "0 created" would read false of it.
    expect(screen.queryByTestId('sync-removal-created')).toBeNull();
  });

  it('gives, where no delete goes, the file that names by their Ids the records to delete in the org', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        runFile: '/home/someone/storage/sync-runs/run-1.ndjson',
        refusal: { code: 'GUARD_BLOCKED', message: 'Deleting records is not allowed.' },
      },
    });

    expect(screen.getByTestId('removal-run-ids-file').textContent).toContain(
      'open each by its Id in DEV-SANDBOX, and delete it there.' +
        '/home/someone/storage/sync-runs/run-1.ndjson',
    );
    expect(screen.queryByTestId('sync-removal-call-production')).toBeNull();
  });

  it('gives back what a run wrote over in a production org without the sweep it refuses there, its call named with the command line that settles it', () => {
    // The removal goes, only giving values back: offered with its sweep
    // ticked, the sweep was refused and the call stayed named, no way out said.
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        created: 0,
        left: [],
        overwritten: 4,
        putBack: [{ objectApiName: 'Account', count: 4 }],
        inFlight: { objectApiName: 'Invoice__c', rows: 2, at: '2026-10-14T08:00:06.000Z' },
        sweepRefused: true,
        runFile: '/home/someone/storage/sync-runs/run-1.ndjson',
      },
    });

    const call = screen.getByTestId('sync-removal-call-production').textContent ?? '';
    expect(call).toContain('no sweep deletes in DEV-SANDBOX, a production org.');
    expect(call).toContain(
      'sandforge sync --remove /home/someone/storage/sync-runs/run-1.ndjson --target ' +
        'DEV-SANDBOX --sweep-list',
    );

    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    expect(screen.queryByTestId('sync-removal-sweep-toggle')).toBeNull();
    expect(sentAll('sync:remove:sweep')).toEqual([]);
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('sync:remove').pop()?.payload).toEqual({ runId: 'run-1' });
  });

  it('says in French that what the list holds is to delete in the org itself if the call wrote it, never even if it did', async () => {
    // "même si l'appel l'a écrit" read "even if the call wrote it": the
    // opposite of what is asked.
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: {
          ...KEPT,
          created: 0,
          left: [],
          inFlight: { objectApiName: 'Invoice__c', rows: 2, at: '2026-10-14T08:00:06.000Z' },
          runFile: '/home/someone/storage/sync-runs/run-1.ndjson',
          refusal: { code: 'GUARD_BLOCKED', message: 'Deleting records is not allowed.' },
        },
      });

      const call = screen.getByTestId('sync-removal-call-production').textContent ?? '';
      expect(call).toContain("puis à supprimer dans DEV-SANDBOX elle-même, si l'appel l'a écrit");
      expect(call).not.toContain('même si');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('gives, for a run into a production org whose user nothing tells, the word that settles its call, never the list, which is refused for it', () => {
    // Given the list, the card promised a settlement the list never made:
    // with no user to look for, the list is refused and names the word.
    const untold: SyncRunRemovalInfo = {
      ...KEPT,
      created: 0,
      left: [],
      inFlight: { objectApiName: 'Invoice__c', rows: 2, at: '2026-10-14T08:00:06.000Z' },
      userUntold: true,
      runFile: '/home/someone/storage/sync-runs/run-1.ndjson',
      refusal: {
        code: 'GUARD_BLOCKED',
        message: 'Deleting records is not allowed in the production org org-dev.',
      },
    };
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: untold });

    const call = screen.getByTestId('sync-removal-call-production').textContent ?? '';
    expect(call).toContain(
      "no list can look for what the run's user created, the run having neither kept that user " +
        'nor written over a record that tells it. Once you are sure nothing of the call is left ' +
        'in DEV-SANDBOX, the command line settles it at your word, deleting nothing and giving ' +
        'nothing back:',
    );
    expect(call).toContain(
      'sandforge sync --remove /home/someone/storage/sync-runs/run-1.ndjson --target ' +
        'DEV-SANDBOX --accept-unread-call Invoice__c@2026-10-14T08:00:06.000Z',
    );
    expect(call).not.toContain('--sweep-list');
    expect(call).not.toContain('settles the call once it finds nothing');
    expect(screen.queryByTestId('sync-removal-remove')).toBeNull();
  });

  it.each([
    ['ORG_GONE', 'The org the run wrote to is no longer connected.', {}, "n'est plus connectée"],
    ['RUNNING', 'The run is still writing.', {}, "L'exécution écrit encore : ce qu"],
    ['RUNNING', 'In another window.', { runningElsewhere: true }, 'dans une autre fenêtre'],
    ['NO_GUARD', 'Production Guard is not initialized.', {}, 'ne tourne pas'],
  ] as const)(
    'says a run refused as %s in the page’s language, with no English of the log beside it',
    async (code, message, beside, said) => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        render(<SyncRunRemoval runId="run-1" />);
        answer('sync:removal:info', 'sync:removal:info:response', {
          info: { ...KEPT, ...beside, refusal: { code, message } },
        });
        const refused = screen.getByTestId('sync-removal-refused').textContent ?? '';
        expect(refused).toContain(said);
        expect(refused).not.toContain(message);
      } finally {
        await i18n.changeLanguage('en');
      }
    },
  );

  it('keeps the reason Production Guard gave under its refusal', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        refusal: { code: 'GUARD_BLOCKED', message: 'Frozen until the audit ends.' },
      },
    });
    expect(screen.getByTestId('sync-removal-refused').textContent).toContain(
      'Frozen until the audit ends.',
    );
  });

  it('says a removal refused as done already in the page’s language, the call it left named with it', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
      confirmRemoval();
      answer('sync:remove', 'sync:remove:error', {
        message: 'What this run created was deleted already, on 2026-10-14T09:00:00.000Z.',
        code: 'ALREADY_REMOVED',
        removedAt: '2026-10-14T09:00:00.000Z',
        call: { objectApiName: 'Contact', rows: 20 },
      });
      const said = (await screen.findByTestId('sync-removal-error')).textContent ?? '';
      expect(said).toContain('Ce que cette exécution a créé a déjà été supprimé, le 2026-10-14');
      expect(said).toContain("L'appel de 20 lignes Contact pendant lequel");
      expect(said).not.toContain('deleted already');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('gives no command line for a run refused for another reason than the guard', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        inFlight: { objectApiName: 'Invoice__c', rows: 2 },
        runFile: '/home/someone/storage/sync-runs/run-1.ndjson',
        refusal: { code: 'ORG_GONE', message: 'The org the run wrote to is no longer connected.' },
      },
    });

    expect(screen.getByTestId('sync-removal-refused')).toBeTruthy();
    expect(screen.queryByTestId('sync-removal-call-production')).toBeNull();
  });

  it('offers it again, its sweep ticked, for a run removed once without the sweep whose call stays named', () => {
    const removedOnce: SyncRunRemovalInfo = {
      ...KEPT,
      left: [],
      removed: REMOVED,
      inFlight: { objectApiName: 'Contact', rows: 20 },
    };
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: removedOnce });

    fireEvent.click(screen.getByTestId('sync-removal-remove'));

    expect((screen.getByTestId('sync-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it('says the call still named after the removal, partial, and what to do in the org before removing again', () => {
    // The rows of a first call tie to nothing of the run, and no sweep takes
    // them: answered success with nothing said, the page sent the user away
    // while the next run of the configuration stayed refused.
    const callOnly: SyncRunRemovalInfo = {
      ...KEPT,
      created: 0,
      left: [],
      inFlight: { objectApiName: 'Account', rows: 2 },
    };
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: callOnly });
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        objects: [],
        status: 'partial',
        inFlightCall: {
          objectApiName: 'Account',
          rows: 2,
          settled: false,
          said: 'the call of 2 Account row(s) the run stopped during stays named: 2 Account record(s) …',
          why: {
            code: 'left',
            left: { tied: 0, late: 0, untied: 0, handWork: 2, kept: 0 },
            window: { from: '2026-10-17T07:59:59Z', to: '2026-10-17T08:02:00Z' },
          },
        },
      },
    });

    const call = screen.getByTestId('sync-removal-call').textContent ?? '';
    expect(call).toContain(
      'The call of 2 Account rows the run stopped during stays named, and the next run of its ' +
        'configuration is refused for it: what it wrote may still be in DEV-SANDBOX. The ' +
        "removal's line below says why, and what settles it.",
    );
    expect(call).toContain('2 Account records created from 2026-10-17');
    expect(call).toContain('the call wrote them, 2 at most, or someone did by hand');
    // The line of the log is English in every language of the page.
    expect(call).not.toContain('row(s)');
    // "The others stay, as listed" was its title, with none listed.
    expect(screen.getByTestId('forge-removal-result').textContent).toBe(
      "Every record this run's file names was deleted from DEV-SANDBOX; what is said above may " +
        'still be there.',
    );
  });

  it('goes on offering what the sweep’s list showed once a removal without it took all the run created', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    fireEvent.click(screen.getByTestId('sync-removal-sweep-toggle'));
    answer('sync:remove:sweep', 'sync:remove:sweep:response', {
      runId: 'run-1',
      listing: {
        looked: ['Task'],
        found: [
          {
            objectApiName: 'Task',
            count: 1,
            names: [],
            classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
          },
        ],
        unread: [],
        handWork: [],
      },
    });
    fireEvent.click(screen.getByTestId('sync-removal-sweep-toggle'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('sync:remove').pop()?.payload).toEqual({ runId: 'run-1' });
    answer('sync:remove', 'sync:remove:response', { result: DONE });
    answer('sync:removal:info', 'sync:removal:info:response', { info: { ...KEPT, left: [] } });

    expect(screen.getByTestId('sync-removal-sweep-left').textContent).toBe(
      'The last list of the sweep shows 1 record in DEV-SANDBOX that no removal has deleted. ' +
        'Delete it with “Sweep first” ticked: the list is read again before you confirm.',
    );
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    expect((screen.getByTestId('sync-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
    const said = screen.getByRole('dialog').textContent;
    expect(said).toContain('Delete from DEV-SANDBOX what its automation created for this run');
    expect(said).toContain(
      'Deletes from DEV-SANDBOX only what the sweep below lists; it goes to its recycle bin. ' +
        'Nothing this run created is left there.',
    );
    expect(said).not.toContain('Deletes from DEV-SANDBOX the records this run created');
    expect(said).not.toContain('Deletes from DEV-SANDBOX what this run created');
  });

  it('goes on offering what came late and a removal’s sweep left, no tick asking for it', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    fireEvent.click(screen.getByTestId('sync-removal-sweep-toggle'));
    const late = [{ objectApiName: 'Task', count: 3 }];
    answer('sync:remove:sweep', 'sync:remove:sweep:response', {
      runId: 'run-1',
      listing: {
        looked: ['Task'],
        found: [
          {
            objectApiName: 'Task',
            count: 5,
            names: [],
            classes: { made: 2, madeOver: 0, late: 3, untied: 0 },
          },
        ],
        late,
        unread: [],
        handWork: [],
      },
    });
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('sync:remove').pop()?.payload).toEqual({ runId: 'run-1', sweep: true });
    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        sweep: {
          status: 'success',
          objects: [
            {
              objectApiName: 'Task',
              found: 2,
              deleted: 2,
              alreadyGone: 0,
              keptChanged: 0,
              refused: 0,
              reasons: [],
            },
          ],
          unread: [],
          handWork: [],
          left: [{ class: 'late', objects: late, option: '--sweep-late' }],
        },
      },
    });
    answer('sync:removal:info', 'sync:removal:info:response', { info: { ...KEPT, left: [] } });

    expect(screen.getByTestId('sync-removal-sweep-left').textContent).toContain(
      'shows 3 records in DEV-SANDBOX that no removal has deleted',
    );
    expect(screen.getByTestId('sync-removal-remove')).toBeTruthy();
  });

  it('goes on offering the sweep of a run whose sweep the network kept from reading all it looks at', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    confirmRemoval();
    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        sweep: {
          status: 'partial',
          objects: [],
          unread: [
            {
              objectApiName: 'Note',
              reason: 'socket hang up',
              code: 'notAnswered',
              said: 'socket hang up',
              mayPass: true,
            },
          ],
          handWork: [],
        },
      },
    });
    answer('sync:removal:info', 'sync:removal:info:response', { info: { ...KEPT, left: [] } });

    expect(screen.getByTestId('forge-sweep-read-again')).toBeTruthy();
    expect(screen.queryByTestId('sync-removal-sweep-left')).toBeNull();
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    expect((screen.getByTestId('sync-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it('says no record created is left when only a value it could not give back is', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    confirmRemoval();

    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        restored: [
          {
            objectApiName: 'Contact',
            planned: 1,
            restored: 0,
            keptChanged: 1,
            alreadyGone: 0,
            refused: 0,
            notKept: 0,
            reasons: [],
          },
        ],
      },
    });

    expect(
      within(screen.getByTestId('forge-removal-result')).getByRole('heading', { level: 4 })
        .textContent,
    ).toBe(
      'No record this run created is left in DEV-SANDBOX; what it could not give back ' +
        'or bring back is listed below.',
    );
  });

  it('asserts no cause of its own for a call still named: the host’s line gives it', () => {
    // It said "tied to nothing the sweep takes. Delete those records" of a
    // call the sweep had left for a refusal, a window too short or the org's
    // clock, where deleting by hand and removing again never ended.
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, inFlight: { objectApiName: 'Contact', rows: 3 } },
    });
    confirmRemoval();
    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        inFlightCall: {
          objectApiName: 'Contact',
          rows: 3,
          settled: false,
          said:
            "the call of 3 Contact row(s) the run stopped during stays named: the sweep's window " +
            'does not reach a minute past the call',
          why: { code: 'windowShort' },
        },
      },
    });

    const call = screen.getByTestId('sync-removal-call').textContent ?? '';
    expect(call).not.toContain('tied to nothing');
    expect(call).not.toContain('Delete');
    expect(call).toContain(
      'The window the sweep looked through does not reach a minute past the call.',
    );
    expect(call).not.toContain('row(s)');
  });

  it('names a call that broke once out as one that broke, in every state the card says it', () => {
    // Said "the call the run stopped during" of every call, the card read
    // false of a run that had ended, its call broken once out.
    const broken = { objectApiName: 'Contact', rows: 1, broke: true as const };
    const removedWith = (inFlightCall: NonNullable<SyncRemovalResult['inFlightCall']>): string => {
      cleanup();
      mockPostMessage.mockClear();
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: { ...KEPT, inFlight: broken },
      });
      confirmRemoval();
      answer('sync:remove', 'sync:remove:response', { result: { ...DONE, inFlightCall } });
      return screen.getByTestId('sync-removal-call').textContent ?? '';
    };

    const settled = removedWith({ ...broken, settled: true, said: 'settled' });
    expect(settled).toBe(
      'The call of 1 Contact row that broke once it was out is settled: the sweep found nothing ' +
        'of it left in its window, and the next run of its configuration is no longer refused ' +
        'for it.',
    );
    const unswept = removedWith({ ...broken, settled: false, said: '', unswept: true });
    expect(unswept).toContain(
      'The call of 1 Contact row that broke once it was out stays named: no sweep looked',
    );
    const named = removedWith({
      ...broken,
      settled: false,
      said: 'the call of 1 Contact row(s) that broke once it was out stays named: …',
    });
    expect(named).toContain('The call of 1 Contact row that broke once it was out stays named,');
    for (const said of [settled, unswept, named]) expect(said).not.toContain('stopped during');

    cleanup();
    mockPostMessage.mockClear();
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, inFlight: broken },
    });
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    answer('sync:remove:sweep', 'sync:remove:sweep:response', {
      runId: 'run-1',
      listing: {
        looked: ['Account', 'Contact'],
        found: [],
        unread: [],
        handWork: [],
        window: { from: '2026-10-14T07:59:59Z', to: '2026-10-14T08:02:00Z' },
      },
      call: { ...broken, settled: true },
    });
    expect(screen.getByTestId('sync-sweep-call-settled').textContent).toBe(
      'The call of 1 Contact row that broke once it was out is settled: this list found nothing ' +
        'of it in its window, and the next run of its configuration is no longer refused for it.',
    );
  });

  it('says of an upsert how many of the records it wrote over are gone, which the org may have made anew', () => {
    const call = { objectApiName: 'Contact', rows: 10, gone: 2 };
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, inFlight: call },
    });
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    answer('sync:remove:sweep', 'sync:remove:sweep:response', {
      runId: 'run-1',
      listing: { looked: ['Contact'], found: [], unread: [], handWork: [] },
      call: { ...call, settled: true },
    });
    expect(screen.getByTestId('sync-sweep-call-settled').textContent).toContain(
      'The call of 10 Contact rows the run stopped during (2 of the records it wrote over are ' +
        'gone: the org may have made them anew) is settled',
    );
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        inFlightCall: { ...call, gone: 1, settled: false, said: '', unswept: true },
      },
    });
    expect(screen.getByTestId('sync-removal-call').textContent).toContain(
      '(1 of the records it wrote over is gone: the org may have made it anew) stays named',
    );
  });

  it('says of a call the org may still be running that the list does not hold all of it, and from when it does', () => {
    // An empty list, read a minute after the window closed, said nothing of
    // the call: it read as nothing left, and the org wrote the records after.
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, inFlight: { objectApiName: 'Contact', rows: 2 } },
    });
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    answer('sync:remove:sweep', 'sync:remove:sweep:response', {
      runId: 'run-1',
      listing: { looked: ['Contact'], found: [], unread: [], handWork: [] },
      call: {
        objectApiName: 'Contact',
        rows: 2,
        settled: false,
        // Local time, as the card says it.
        retryAt: new Date(2026, 9, 14, 8, 10, 5).toISOString(),
      },
    });

    const said = screen.getByTestId('sync-sweep-call-running').textContent;
    expect(said).toContain(
      'The call of 2 Contact rows the run stopped during may still be running',
    );
    expect(said).toContain('what it writes after this list was read is not in it');
    expect(said).toContain('from 2026-10-14 08:10:05 on');
    expect(screen.queryByTestId('sync-sweep-call-settled')).toBeNull();
  });

  it('says of a call whose object the list could not read that what it left is not known, and offers no word', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, inFlight: { objectApiName: 'Contact', rows: 2 } },
    });
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    answer('sync:remove:sweep', 'sync:remove:sweep:response', {
      runId: 'run-1',
      listing: {
        looked: ['Contact'],
        found: [],
        unread: [{ objectApiName: 'Contact', reason: 'QUERY_TIMEOUT' }],
        handWork: [],
      },
      call: {
        objectApiName: 'Contact',
        rows: 2,
        settled: false,
        why: { code: 'unread', said: 'QUERY_TIMEOUT' },
      },
    });

    const said = screen.getByTestId('sync-sweep-call-unread').textContent;
    expect(said).toContain('The sweep could not read Contact in ');
    expect(said).toContain('(QUERY_TIMEOUT): what the call left there is not known.');
    expect(screen.queryByTestId('sync-removal-call-unchecked')).toBeNull();
    expect(screen.queryByTestId('sync-sweep-call-settled')).toBeNull();
  });

  it('says the call settled once the sweep found nothing of it left', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, inFlight: { objectApiName: 'Contact', rows: 1 } },
    });
    confirmRemoval();

    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        inFlightCall: { objectApiName: 'Contact', rows: 1, settled: true, said: 'settled' },
      },
    });

    expect(screen.getByTestId('sync-removal-call').textContent).toBe(
      'The call of 1 Contact row the run stopped during is settled: the sweep found nothing of ' +
        'it left in its window, and the next run of its configuration is no longer refused for it.',
    );
  });

  it('names a Bulk API job no line answers and the command that accepts it, offering no removal for it', () => {
    // No sweep settles a job: offered a removal for it, the page was refused.
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        created: 0,
        left: [],
        jobs: [{ objectApiName: 'Account', rows: 250, job: '750000000000001AAA' }],
        runFile: '/home/someone/storage/sync-runs/run-1.ndjson',
      },
    });

    const job = screen.getByTestId('sync-removal-job-750000000000001AAA').textContent ?? '';
    expect(job).toContain('Bulk API job 750000000000001AAA of 250 Account rows');
    // Without --target, the command line refused it before reading a thing.
    expect(job).toContain(
      'sandforge sync --remove /home/someone/storage/sync-runs/run-1.ndjson --target DEV-SANDBOX ' +
        '--accept-unread-job 750000000000001AAA',
    );
    expect(job).not.toContain('<alias>');
    expect(screen.queryByTestId('sync-removal-remove')).toBeNull();
    // "0 created", while the job writes rows no file names, read false.
    expect(screen.queryByTestId('sync-removal-created')).toBeNull();
  });

  it('quotes a run file whose path a shell would split, its backslashes and quotes escaped', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        created: 0,
        left: [],
        jobs: [{ objectApiName: 'Account', rows: 250, job: '750000000000001AAA' }],
        runFile: 'C:\\Users\\Jo "J" Doe\\sync-runs\\run-1.ndjson',
      },
    });

    expect(screen.getByTestId('sync-removal-job-750000000000001AAA').textContent).toContain(
      'sandforge sync --remove "C:\\\\Users\\\\Jo \\"J\\" Doe\\\\sync-runs\\\\run-1.ndjson" --target',
    );
  });

  it('names the target <alias> in the job’s command when it has no alias of its own, and says to give it one', () => {
    // The registry's alias of such an org is the user's login: never on a line.
    useOrgStore.setState({
      orgs: [
        {
          ...DEV,
          alias: 'someone@example.test',
          username: 'someone@example.test',
          orgId: '00D000000000001AAA',
        } as SalesforceOrg,
      ],
    });
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        created: 0,
        left: [],
        jobs: [{ objectApiName: 'Account', rows: 250, job: '750000000000001AAA', state: 'unread' }],
        runFile: '/home/someone/storage/sync-runs/run-1.ndjson',
      },
    });

    const job = screen.getByTestId('sync-removal-job-750000000000001AAA').textContent ?? '';
    expect(job).toContain('--target <alias> --accept-unread-job 750000000000001AAA');
    expect(job).toContain('00D000000000001AAA has no alias of its own');
    expect(job).not.toContain('someone@example.test');
  });

  it('says to wait for a job still running in the org, and gives no command, which would be refused', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        created: 0,
        left: [],
        jobs: [
          { objectApiName: 'Account', rows: 250, job: '750000000000001AAA', state: 'running' },
        ],
        runFile: '/home/someone/storage/sync-runs/run-1.ndjson',
      },
    });

    const job = screen.getByTestId('sync-removal-job-750000000000001AAA').textContent ?? '';
    expect(job).toBe(
      'Bulk API job 750000000000001AAA of Account is still running in DEV-SANDBOX: wait for it ' +
        'to end. It is read back by its id as the run is listed again, and what it created is ' +
        'deleted with the rest.',
    );
    expect(screen.queryByTestId('sync-removal-remove')).toBeNull();
  });

  it('says the call stays named after a removal without the sweep, partial, and to remove again with the sweep', () => {
    // Answered success with nothing of the call, the card said nothing more
    // while the next run of the configuration stayed refused.
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, inFlight: { objectApiName: 'Contact', rows: 1 } },
    });
    confirmRemoval();

    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        inFlightCall: {
          objectApiName: 'Contact',
          rows: 1,
          settled: false,
          said: '',
          unswept: true,
        },
      },
    });

    expect(screen.getByTestId('sync-removal-call').textContent).toBe(
      'The call of 1 Contact row the run stopped during stays named: no sweep looked through its ' +
        "window, and the next run of its configuration is refused for it. Delete this run's " +
        'records again with “Sweep first” ticked.',
    );
  });

  it('offers nothing for a run with nothing left and no call named', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, left: [], removed: REMOVED },
    });

    expect(screen.queryByTestId('sync-removal-remove')).toBeNull();
  });

  it('sends the run, never its records, once the org name is typed, with the changed ones when ticked', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });

    confirmRemoval({ includeChanged: true });

    expect(sentAll('sync:remove').pop()?.payload).toEqual({ runId: 'run-1', includeChanged: true });
  });

  it('names, for a call nothing of the run is left to check, the command that settles it at your word', () => {
    // No sweep can settle it: named nowhere, the next run stayed refused.
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, inFlight: { objectApiName: 'Contact', rows: 3 } },
    });
    confirmRemoval();
    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        inFlightCall: {
          objectApiName: 'Contact',
          rows: 3,
          settled: false,
          said: '',
          unchecked: {
            at: '2026-10-14T08:00:06.000Z',
            runFile: '/home/someone/storage/sync-runs/run-1.ndjson',
          },
        },
      },
    });

    // One instruction: what a sweep, or a deletion by hand, would do is not said.
    expect(screen.getByTestId('sync-removal-call').textContent).not.toContain('Sweep first');
    const unchecked = screen.getByTestId('sync-removal-call-unchecked').textContent ?? '';
    expect(unchecked).toContain(
      'Nothing the run created is left in DEV-SANDBOX or its recycle bin to date the window of ' +
        'its call of Contact',
    );
    expect(unchecked).toContain(
      'sandforge sync --remove /home/someone/storage/sync-runs/run-1.ndjson --target DEV-SANDBOX ' +
        '--accept-unread-call Contact@2026-10-14T08:00:06.000Z',
    );
    // The command is the run's removal, as the card says it.
    expect(unchecked).toContain('as that removal deletes or gives back the rest of the run');
  });

  it('says, of a run that created nothing whose user nothing tells, why no sweep checks its call', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, inFlight: { objectApiName: 'Contact', rows: 3 } },
    });
    confirmRemoval();
    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        inFlightCall: {
          objectApiName: 'Contact',
          rows: 3,
          settled: false,
          said: 'stays named: the sweep was refused',
          unchecked: {
            at: '2026-10-14T08:00:06.000Z',
            runFile: '/home/someone/storage/sync-runs/run-1.ndjson',
            why: 'userUnknown',
          },
        },
      },
    });

    const call = screen.getByTestId('sync-removal-call').textContent ?? '';
    expect(call).toContain(
      'The run created nothing in DEV-SANDBOX to tell the user it wrote as, whom a sweep looks for',
    );
    expect(call).not.toContain('stays named: the sweep was refused');
  });

  it('says what the call may have left to look at, then the command that settles it at your word', () => {
    // Sent to delete them, and offered nothing else, the person was left
    // between a colleague's cases and a run no removal settled.
    const word =
      'sandforge sync --remove /home/someone/storage/sync-runs/run-1.ndjson --target DEV-SANDBOX ' +
      '--accept-unread-call Case@2026-10-14T08:00:06.000Z';
    const unchecked = {
      at: '2026-10-14T08:00:06.000Z',
      runFile: '/home/someone/storage/sync-runs/run-1.ndjson',
      why: 'handWork',
    };
    const look =
      'Look in DEV-SANDBOX at the Case records the call may have written, and delete there only ' +
      'those you know are its own. Once you have, the command line settles it at your word, ' +
      'deleting nothing of the call, as that removal deletes or gives back the rest of the run; ' +
      'what stays of it is in no file, and no removal names it again:';
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, inFlight: { objectApiName: 'Case', rows: 3 } },
    });
    // The confirmation's list offers it already.
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    answer('sync:remove:sweep', 'sync:remove:sweep:response', {
      runId: 'run-1',
      listing: { looked: ['Case'], found: [], unread: [], handWork: [] },
      call: { objectApiName: 'Case', rows: 3, settled: false, unchecked },
    });
    expect(screen.getByTestId('sync-removal-call-unchecked').textContent).toBe(look + word);

    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        inFlightCall: {
          objectApiName: 'Case',
          rows: 3,
          settled: false,
          said: '',
          why: {
            code: 'left',
            left: { tied: 0, late: 0, untied: 0, handWork: 8, kept: 0 },
            window: { from: '2026-10-14T07:59:59Z', to: '2026-10-14T08:10:06Z' },
          },
          unchecked,
        },
      },
    });

    const call = screen.getByTestId('sync-removal-call').textContent ?? '';
    expect(call).toContain('stays named, and the next run of its configuration is refused for it');
    expect(call).toContain('8 Case records created from 2026-10-14');
    expect(call.endsWith(look + word)).toBe(true);
  });

  it('says the call the confirmation’s list settled, finding nothing of it, as the list’s doing', () => {
    // Settled by the list as --sweep-list settles it: said nowhere, the card
    // still read as if the call kept the next run refused. Said "the sweep
    // found nothing", it named a sweep that never ran.
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, inFlight: { objectApiName: 'Contact', rows: 3 } },
    });
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    answer('sync:remove:sweep', 'sync:remove:sweep:response', {
      runId: 'run-1',
      listing: {
        looked: ['Account', 'Contact'],
        found: [],
        unread: [],
        handWork: [],
        window: { from: '2026-10-14T07:59:59Z', to: '2026-10-14T08:02:00Z' },
      },
      call: { objectApiName: 'Contact', rows: 3, settled: true },
    });

    expect(screen.getByTestId('sync-sweep-call-settled').textContent).toBe(
      'The call of 3 Contact rows the run stopped during is settled: this list found nothing of ' +
        'it in its window, and the next run of its configuration is no longer refused for it.',
    );
  });

  describe('its call settled by the confirmation’s list, no record of the run left', () => {
    /** Removed once without the sweep: nothing left but the call. */
    const CUT: SyncRunRemovalInfo = {
      ...KEPT,
      left: [],
      removed: REMOVED,
      inFlight: { objectApiName: 'Contact', rows: 20 },
    };
    const looked: ForgeSweepListing = {
      looked: ['Contact'],
      found: [],
      unread: [],
      handWork: [],
      window: { from: '2026-10-14T07:59:59Z', to: '2026-10-14T08:02:00Z' },
    };
    const listed = (
      listing: Partial<ForgeSweepListing> = {},
      info: Partial<SyncRunRemovalInfo> = {},
    ): void => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: { ...CUT, ...info } });
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      answer('sync:remove:sweep', 'sync:remove:sweep:response', {
        runId: 'run-1',
        listing: { ...looked, ...listing },
        call: { objectApiName: 'Contact', rows: 20, settled: true },
      });
    };
    /** Type the org's name, confirm, and what the removal asked. */
    const confirmed = (): Record<string, unknown> | undefined => {
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      return sentAll('sync:remove').pop()?.payload;
    };

    it('lets no one confirm a removal with nothing left to take, and reads the run again as it closes', () => {
      // Confirmed, the removal answered that the run was removed already.
      listed();

      expect(screen.getByTestId('danger-held').textContent).toBe(
        'The list above settled the call, and nothing else is left of this run for a removal to ' +
          'delete or give back. Close this window: nothing was changed in the org.',
      );
      expect(confirmed()).toBeUndefined();

      const before = sentAll('sync:removal:info').length;
      fireEvent.click(screen.getByTestId('danger-dismiss-btn'));
      expect(sentAll('sync:removal:info')).toHaveLength(before + 1);
    });

    it('confirms still what that list shows the automation made', () => {
      listed({
        found: [
          {
            objectApiName: 'Task',
            count: 2,
            names: [],
            classes: { made: 2, madeOver: 0, late: 0, untied: 0 },
          },
        ],
      });

      expect(screen.queryByTestId('danger-held')).toBeNull();
      expect(confirmed()).toEqual({ runId: 'run-1', sweep: true });
    });

    it('confirms still when the list could not read an object', () => {
      listed({ unread: [{ objectApiName: 'Task', reason: 'INSUFFICIENT_ACCESS' }] });

      expect(screen.queryByTestId('danger-held')).toBeNull();
      expect(confirmed()).toEqual({ runId: 'run-1', sweep: true });
    });

    it.each<[string, Partial<SyncRunRemovalInfo>]>([
      ['gives back', { putBack: [{ objectApiName: 'Account', count: 2 }], overwritten: 2 }],
      ['brings back', { bringBack: [{ objectApiName: 'Account', count: 2 }], deleted: 2 }],
      ['deletes', { left: [{ objectApiName: 'Account', count: 2 }] }],
    ])('confirms still what the removal %s', (_what, info) => {
      listed({}, info);

      expect(screen.queryByTestId('danger-held')).toBeNull();
      expect(confirmed()).toEqual({ runId: 'run-1', sweep: true });
    });
  });

  it('lists what a sweep would take once asked, sends the removal with it, and says what it swept', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });

    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    // Nothing is read of the org until the sweep is ticked.
    expect(sentAll('sync:remove:sweep')).toEqual([]);
    fireEvent.click(screen.getByTestId('sync-removal-sweep-toggle'));
    expect(sentAll('sync:remove:sweep').pop()?.payload).toEqual({ runId: 'run-1' });
    expect(screen.getByTestId('sync-sweep-loading')).toBeTruthy();
    answer('sync:remove:sweep', 'sync:remove:sweep:response', {
      runId: 'run-1',
      listing: {
        looked: ['Account', 'Task'],
        found: [{ objectApiName: 'Task', count: 2, names: ['Follow up'] }],
        unread: [],
        handWork: [],
        window: { from: '2026-10-14T07:59:59Z', to: '2026-10-14T08:02:00Z' },
      },
    });
    expect(screen.getByTestId('sync-removal-sweep').textContent).toContain('Follow up');

    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('sync:remove').pop()?.payload).toEqual({ runId: 'run-1', sweep: true });

    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        sweep: {
          status: 'success',
          objects: [
            {
              objectApiName: 'Task',
              found: 2,
              deleted: 2,
              alreadyGone: 0,
              keptChanged: 0,
              refused: 0,
              reasons: [],
            },
          ],
          unread: [],
          handWork: [],
        },
      },
      operationId: 'req-1',
    });
    expect(screen.getByTestId('forge-sweep-result')).toBeTruthy();
  });

  /** What the sweep lists of the run: what it takes, what came late, what is tied to nothing. */
  const TOLD_LISTING = {
    looked: ['Account', 'Task'],
    found: [
      {
        objectApiName: 'Task',
        count: 4,
        names: ['Follow up'],
        classes: { made: 1, madeOver: 1, late: 1, untied: 1 },
      },
    ],
    unread: [],
    handWork: [],
    late: [{ objectApiName: 'Task', count: 1 }],
    untied: { objects: [{ objectApiName: 'Task', count: 1 }] },
  };

  it('shows the classes of what it found, and sends what is ticked under the list', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    fireEvent.click(screen.getByTestId('sync-removal-sweep-toggle'));
    answer('sync:remove:sweep', 'sync:remove:sweep:response', {
      runId: 'run-1',
      listing: TOLD_LISTING,
    });

    expect(screen.getByTestId('forge-sweep-takes').textContent).toContain('deletes 2 records');
    expect(screen.getByTestId('forge-sweep-classes-Task').textContent).toContain(
      '1 made on a record it wrote over',
    );
    expect(screen.getByTestId('forge-sweep-stays')).toBeTruthy();
    fireEvent.click(screen.getByTestId('forge-sweep-late-tick'));
    fireEvent.click(screen.getByTestId('forge-sweep-untied-tick'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sentAll('sync:remove').pop()?.payload).toEqual({
      runId: 'run-1',
      sweep: true,
      sweepLate: true,
      sweepUntied: true,
    });
  });

  it('says in the page’s language why what is tied to nothing, or the whole list, is refused', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      fireEvent.click(screen.getByTestId('sync-removal-sweep-toggle'));
      answer('sync:remove:sweep', 'sync:remove:sweep:response', {
        runId: 'run-1',
        listing: {
          ...TOLD_LISTING,
          untied: {
            ...TOLD_LISTING.untied,
            refusal: 'Another run of this machine wrote.',
            refusalReasons: [{ code: 'otherRuns', runs: 1 }, { code: 'otherMachines' }],
          },
        },
      });
      const refused = screen.getByTestId('forge-sweep-untied-refused').textContent;
      expect(refused).toContain('une autre exécution de cette machine a écrit dans la cible');
      expect(refused).not.toContain('Another run');

      // Read again, the list is refused whole.
      fireEvent.click(screen.getByTestId('sync-removal-sweep-toggle'));
      fireEvent.click(screen.getByTestId('sync-removal-sweep-toggle'));
      answer('sync:remove:sweep', 'sync:remove:sweep:error', {
        message: 'The org the run wrote to is no longer connected.',
        code: 'ORG_GONE',
        retryable: false,
      });
      expect((await screen.findByTestId('sync-sweep-error')).textContent).toContain(
        fr.runRemoval.sync.refusedOrgGone,
      );
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });

  it('keeps what is tied to nothing, with the extension’s words, when taking it is refused', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    fireEvent.click(screen.getByTestId('sync-removal-remove'));
    fireEvent.click(screen.getByTestId('sync-removal-sweep-toggle'));
    answer('sync:remove:sweep', 'sync:remove:sweep:response', {
      runId: 'run-1',
      listing: {
        ...TOLD_LISTING,
        untied: { ...TOLD_LISTING.untied, refusal: 'Another run of this machine wrote.' },
      },
    });

    expect((screen.getByTestId('forge-sweep-untied-tick') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId('forge-sweep-untied-refused').textContent).toContain(
      'Another run of this machine wrote.',
    );
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('sync:remove').pop()?.payload).toEqual({ runId: 'run-1', sweep: true });
  });

  it('proposes the sweep after a removal that left records for what the automation made', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    confirmRemoval();
    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        objects: [
          {
            ...DONE.objects[1],
            deleted: 0,
            keptDependents: 2,
            heldBy: ['Task'],
            heldByAutomation: 2,
            automationHolders: ['Task'],
          },
        ],
      },
      operationId: 'req',
    });

    expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toContain(
      "2 records of this run were kept for records created under them during the run, as its user, likely by the target's automation: Task.",
    );
    expect(sentAll('sync:remove:sweep')).toEqual([]);
    fireEvent.click(screen.getByTestId('forge-removal-take-back-made'));

    expect((screen.getByTestId('sync-removal-sweep-toggle') as HTMLInputElement).checked).toBe(
      true,
    );
    expect(sentAll('sync:remove:sweep').pop()?.payload).toEqual({ runId: 'run-1' });
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(sentAll('sync:remove').pop()?.payload).toEqual({ runId: 'run-1', sweep: true });
  });

  it('proposes no sweep once Production Guard allows no delete: it names what held them all the same', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    confirmRemoval();
    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        objects: [
          {
            ...DONE.objects[1],
            deleted: 0,
            keptDependents: 2,
            heldBy: ['Task'],
            heldByAutomation: 2,
            automationHolders: ['Task'],
          },
        ],
      },
      operationId: 'req',
    });
    expect(screen.getByTestId('forge-removal-take-back-made')).toBeTruthy();

    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        refusal: { code: 'GUARD_BLOCKED', message: 'Production Guard allows no delete.' },
      },
    });

    expect(screen.getByTestId('forge-removal-held-by-automation')).toBeTruthy();
    expect(screen.queryByTestId('forge-removal-take-back-made')).toBeNull();
  });

  describe('its button', () => {
    /** Open the confirmation of a run that kept `info`, and read what its button says. */
    function buttonOf(info: Partial<SyncRunRemovalInfo>, remove = 'sync-removal-remove'): string {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: { ...KEPT, ...info },
      });
      fireEvent.click(screen.getByTestId(remove));
      return screen.getByTestId('danger-confirm-btn').textContent ?? '';
    }

    const accounts = [{ objectApiName: 'Account', count: 2 }];

    it('says what goes, files named', () => {
      expect(buttonOf({})).toBe('Delete 3 records and files');
    });

    it('says records alone are records', () => {
      expect(buttonOf({ left: accounts })).toBe('Delete 2 records');
    });

    it('says a run that only wrote over records gives them back', () => {
      expect(buttonOf({ created: 0, left: [], overwritten: 2, putBack: accounts })).toBe(
        'Give back 2 records',
      );
    });

    it('says a run that only deleted brings its records back', () => {
      expect(buttonOf({ created: 0, left: [], deleted: 2, bringBack: accounts })).toBe(
        'Bring back 2 records',
      );
    });

    it('says a run that created and wrote over records deletes or gives them back, every record counted', () => {
      expect(buttonOf({ left: accounts, overwritten: 2, putBack: accounts })).toBe(
        'Delete or give back 4 records',
      );
    });

    it('says no delete of a run that created nothing, whatever it wrote over and deleted', () => {
      expect(
        buttonOf({
          created: 0,
          left: [],
          overwritten: 2,
          putBack: accounts,
          deleted: 2,
          bringBack: accounts,
        }),
      ).toBe('Give back 4 records');
    });

    it.each([
      [
        'gives back the values of a run that created nothing',
        { created: 0, left: [], overwritten: 2, putBack: accounts },
        'Give back 2 records, and delete those of the sweep',
      ],
      [
        'brings back the records of a run that only deleted',
        { created: 0, left: [], deleted: 2, bringBack: accounts },
        'Bring back 2 records, and delete those of the sweep',
      ],
      [
        'deletes or gives back those of a run that created some too',
        { left: accounts, overwritten: 2, putBack: accounts },
        'Delete or give back 4 records, and delete those of the sweep',
      ],
    ])('says, the sweep ticked, that it %s, and what the sweep deletes', (_, info, said) => {
      buttonOf(info);
      fireEvent.click(screen.getByTestId('sync-removal-sweep-toggle'));
      expect(screen.getByTestId('danger-confirm-btn').textContent).toBe(said);
    });
  });

  it('sends no sweep unless it is ticked, and reads nothing of the org for one', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });

    confirmRemoval();

    expect(sentAll('sync:remove:sweep')).toEqual([]);
    expect(sentAll('sync:remove').pop()?.payload).toEqual({ runId: 'run-1' });
  });

  it('shows what the removal did, what the configuration forgets, and reads the run again', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    confirmRemoval();
    const asked = sentAll('sync:removal:info').length;

    answer('sync:remove', 'sync:remove:response', { result: DONE, operationId: 'req-1' });

    expect(
      within(screen.getByTestId('forge-removal-result')).getByRole('heading').textContent,
    ).toBe('No record this run created is left in DEV-SANDBOX.');
    expect(screen.getByTestId('sync-removal-read-whole').textContent).toBe(
      'The next run of Accounts reads Account whole: the copies its watermark counted on are gone.',
    );
    expect(screen.getByTestId('sync-removal-files-forgotten').textContent).toBe(
      'Accounts no longer counts 1 file as copied: its next full read copies it again.',
    );
    expect(sentAll('sync:removal:info').length).toBe(asked + 1);
  });

  it('hands the keyboard to the line of the removal while it runs, then to its report', async () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    pressFromTheKeyboard(screen.getByTestId('sync-removal-remove'));
    await confirmFromTheKeyboard(DEV.alias);
    expect(keyboardOn()).toBe('sync-removal-removing');

    answer('sync:remove', 'sync:remove:response', { result: DONE, operationId: 'req-1' });
    expect(document.activeElement).toBe(
      within(screen.getByTestId('forge-removal-result')).getAllByRole('heading')[0],
    );
  });

  it('offers a Cancel while the removal runs, sent to the registry under the request id', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
    confirmRemoval();

    fireEvent.click(screen.getByTestId('sync-removal-cancel'));

    expect(sentAll('execution:abort').pop()?.payload).toEqual({
      operationId: sentAll('sync:remove').pop()?.id,
    });
    expect(screen.getByTestId('sync-removal-removing').textContent).toContain('Stopping');
  });

  it('offers nothing where Production Guard allows no delete, and says why with its reason', () => {
    render(<SyncRunRemoval runId="run-1" />);

    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        refusal: {
          code: 'GUARD_BLOCKED',
          message: 'delete is not allowed on production org org-dev',
        },
      },
    });

    expect(screen.queryByTestId('sync-removal-remove')).toBeNull();
    expect(screen.getByTestId('sync-removal-refused').textContent).toContain(
      'Production Guard allows no delete in DEV-SANDBOX, a production org: what this run created stays there.',
    );
    expect(screen.getByTestId('sync-removal-refused').textContent).toContain(
      'delete is not allowed on production org org-dev',
    );
  });

  it('tells the results beside it what the removals took, whole once nothing and no call is left', () => {
    const removed = {
      removedAt: '2026-10-14T09:00:00.000Z',
      deleted: 3,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    };
    const noted = (info: Partial<SyncRunRemovalInfo>) => {
      cleanup();
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: { ...KEPT, ...info } });
      return useRunDeletionStore.getState().byRun['run-1'];
    };

    expect(noted({})).toBeUndefined();
    expect(noted({ removed, left: [{ objectApiName: 'Account', count: 1 }] })).toEqual({
      at: removed.removedAt,
      whole: false,
      callSettled: true,
    });
    // A call still open may have written what no count here holds.
    expect(noted({ removed, left: [], inFlight: { objectApiName: 'Contact', rows: 20 } })).toEqual({
      at: removed.removedAt,
      whole: false,
    });
    expect(noted({ removed, left: [] })).toEqual({
      at: removed.removedAt,
      whole: true,
      callSettled: true,
    });
    // One that wrote over records is undone, not deleted alone.
    expect(noted({ removed, left: [], overwritten: 2 })).toEqual({
      at: removed.removedAt,
      whole: true,
      gaveBack: true,
      callSettled: true,
    });
    expect(
      noted({
        removed,
        left: [],
        overwritten: 2,
        putBack: [{ objectApiName: 'Account', count: 1 }],
      })?.whole,
    ).toBe(false);
  });

  it('offers what is left after a removal that left some, with its mark', () => {
    render(<SyncRunRemoval runId="run-1" />);

    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        left: [{ objectApiName: 'Account', count: 1 }],
        removed: {
          removedAt: '2026-10-14T09:00:00.000Z',
          deleted: 2,
          alreadyGone: 0,
          kept: 1,
          refused: 0,
        },
      },
    });

    expect(screen.getByTestId('forge-removal-mark').textContent).toContain('2 deleted');
    expect(screen.getByTestId('sync-removal-remove').textContent).toBe(
      'Delete what is left of what this run created',
    );
  });

  it('says so when nothing the run created is kept any more', () => {
    render(<SyncRunRemoval runId="run-1" />);

    answer('sync:removal:info', 'sync:removal:info:response', { info: null });

    expect(screen.getByTestId('sync-removal-not-kept').textContent).toContain('is no longer kept');
  });

  describe('a run that wrote over records of the target', () => {
    /** An upsert that matched three accounts and created nothing. */
    const OVER: SyncRunRemovalInfo = {
      ...KEPT,
      created: 0,
      left: [],
      overwritten: 3,
      putBack: [{ objectApiName: 'Account', count: 3 }],
    };

    it('says what goes first, by object, then what comes back, then what stays, the rules under Details', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: {
          ...OVER,
          created: 3,
          left: [
            { objectApiName: 'Contact', count: 2 },
            { objectApiName: 'Account', count: 1 },
          ],
          deleted: 1,
          bringBack: [{ objectApiName: 'Case', count: 1 }],
        },
      });
      fireEvent.click(screen.getByTestId('sync-removal-remove'));

      const said = screen.getByRole('dialog').textContent ?? '';
      const order = [
        'Deletes from DEV-SANDBOX the records below; they go to its recycle bin.',
        'Contact: 2 records',
        'Account: 1 record',
        'Gives the records below, in DEV-SANDBOX, the values they held before the run.',
        'Account: 3 records to be given back',
        'Brings back from the recycle bin of DEV-SANDBOX the records below, which the run deleted',
        'Case: 1 record to be brought back',
        'Stays in DEV-SANDBOX: what someone changed since the run or added records to',
      ].map((text) => said.indexOf(text));
      expect(order).not.toContain(-1);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      const more = screen.getByTestId('danger-more') as HTMLDetailsElement;
      expect(more.open).toBe(false);
      expect(said.indexOf('is read as the target')).toBeGreaterThan(order[order.length - 1]);
      // The order it runs in, and whose changes it cannot tell: still said.
      expect(more.textContent).toContain('First gives the records this run wrote over');
      expect(more.textContent).toContain('cannot be told from what the run wrote');
    });

    it('says nothing is deleted when it only gives values back, and that the rest keeps its own when none is given back', () => {
      const { unmount } = render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: OVER });
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      expect(screen.getByTestId('sync-removal-stays').textContent).toBe(
        'Nothing is deleted. A record changed since the run keeps its values, unless you ' +
          'include it below.',
      );
      unmount();

      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: { ...KEPT, overwritten: 3, putBack: [] },
      });
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      expect(screen.getByTestId('sync-removal-stays').textContent).toContain(
        'What the run wrote over keeps the values it has now.',
      );
    });

    it('says what it wrote over, offers to give it back, and names what goes back before anything is written', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: OVER });

      expect(screen.queryByTestId('sync-removal-created')).toBeNull();
      expect(screen.getByTestId('sync-removal-overwritten').textContent).toBe(
        '3 records of DEV-SANDBOX written over, their values from before kept on this machine',
      );
      // A run that created nothing: what it wrote over is what it gives back.
      expect(screen.getByRole('heading', { level: 5 }).textContent).toBe(
        'What this run wrote over',
      );
      expect(screen.getByTestId('sync-removal-remove').textContent).toBe(
        'Give back what this run wrote over',
      );
      fireEvent.click(screen.getByTestId('sync-removal-remove'));

      expect(screen.getByTestId('danger-title').textContent).toBe(
        'Give back what this run wrote over in DEV-SANDBOX',
      );
      expect(screen.getByRole('dialog').textContent).toContain(
        'Gives the records this run wrote over in DEV-SANDBOX',
      );
      expect(screen.getByRole('dialog').textContent).toContain(
        'It created nothing, and nothing is deleted.',
      );
      expect(screen.getByRole('dialog').textContent).not.toContain('keep their new values');
      // What a colleague changed as it wrote stays, whose changes are read as
      // the automation's, and what keeps one of those.
      expect(screen.getByRole('dialog').textContent).toContain(
        'a record changed since the run, or by someone else while it was still writing, stays as it is',
      );
      expect(screen.getByRole('dialog').textContent).toContain(
        'To keep one of those records, change any field of it in DEV-SANDBOX before this removal',
      );
      // Nor whose changes it cannot tell from the run's own.
      expect(screen.getByRole('dialog').textContent).toContain(
        'by someone signed in as the user it writes as, cannot be told from what the run wrote',
      );
      // It created nothing: nothing goes from under a record it keeps.
      expect(screen.getByRole('dialog').textContent).not.toContain('under a record that is kept');
      expect(screen.getByTestId('sync-removal-put-back-Account').textContent).toBe(
        'Account: 3 records to be given back their values from before the run',
      );
      expect(screen.queryByTestId('forge-removal-plan')).toBeNull();
    });

    it('shows what the removal gave back, and what it left with why', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: OVER });
      confirmRemoval();

      answer('sync:remove', 'sync:remove:response', {
        result: {
          runId: 'run-1',
          status: 'partial',
          includeChanged: false,
          finishedAt: '2026-10-14T09:00:00.000Z',
          objects: [],
          restored: [
            {
              objectApiName: 'Account',
              planned: 3,
              restored: 2,
              keptChanged: 1,
              alreadyGone: 0,
              refused: 0,
              notKept: 0,
              reasons: [],
            },
          ],
        },
        operationId: 'req-1',
      });

      // Nothing deleted, nothing said of deletes.
      expect(screen.queryByTestId('forge-removal-result')).toBeNull();
      expect(screen.getByTestId('sync-removal-restored-Account').textContent).toBe(
        'Account: 2 of 3 given back their values from before the run · changed since the run, ' +
          'left as they are: 1',
      );
    });

    it('says apart what a colleague changed as the run wrote, and names whose changes it read as the automation’s', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: OVER });
      confirmRemoval();

      answer('sync:remove', 'sync:remove:response', {
        result: {
          runId: 'run-1',
          status: 'partial',
          includeChanged: false,
          finishedAt: '2026-10-14T09:00:00.000Z',
          objects: [],
          restored: [
            {
              objectApiName: 'Account',
              planned: 3,
              restored: 1,
              keptChanged: 2,
              keptChangedDuring: 1,
              redatedByAutomation: { count: 1, users: ['005000000000066AAA'] },
              alreadyGone: 0,
              refused: 0,
              notKept: 0,
              reasons: [],
            },
          ],
          userNames: { '005000000000066AAA': 'Data Integration' },
        },
        operationId: 'req-1',
      });

      expect(screen.getByTestId('sync-removal-restored-Account').textContent).toContain(
        'Account: 1 of 3 given back their values from before the run · changed since the run, ' +
          'left as they are: 1 · changed by someone else while the run was still writing, left ' +
          'as they are: 1',
      );
      expect(
        screen.getByTestId('sync-removal-restored-redated-by-automation-Account').textContent,
      ).toMatch(/^1 last changed as the run wrote by Data Integration, who/);
    });

    it('says what it gave back but for the fields the org no longer takes, and names them', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: OVER });
      confirmRemoval();

      answer('sync:remove', 'sync:remove:response', {
        result: {
          runId: 'run-1',
          status: 'partial',
          includeChanged: false,
          finishedAt: '2026-10-14T09:00:00.000Z',
          objects: [],
          restored: [
            {
              objectApiName: 'Account',
              planned: 3,
              restored: 2,
              restoredWithout: 1,
              keptChanged: 0,
              alreadyGone: 0,
              refused: 0,
              notKept: 0,
              reasons: ['Account.Industry: the value from before is no longer taken'],
            },
          ],
        },
        operationId: 'req-1',
      });

      expect(screen.getByTestId('sync-removal-restored-Account').textContent).toContain(
        "given back but for fields DEV-SANDBOX no longer takes, which keep the run's values: 1",
      );
      expect(screen.getByTestId('sync-removal-restored-Account').textContent).toContain(
        'Account.Industry: the value from before is no longer taken',
      );
    });

    it('says until when the values are kept, and that a backup gone gives back none of its records', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: {
          ...OVER,
          putBack: [{ objectApiName: 'Account', count: 2 }],
          putBackNotKept: 1,
          putBackKeptUntil: '2026-11-13T08:00:00.000Z',
        },
      });

      expect(screen.getByTestId('sync-removal-overwritten').textContent).toMatch(
        /kept on this machine · kept until 2026-11-13 \d\d:\d\d \(sandforge\.backup\.maxAgeDays\)$/,
      );
      expect(screen.getByTestId('sync-removal-put-back-not-kept').textContent).toBe(
        'Values from before no longer kept (past sandforge.backup.maxAgeDays, or deleted from ' +
          "the Backups tab): 1. Those records keep the run's values.",
      );
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      expect(screen.getByTestId('sync-removal-confirm-not-kept')).toBeTruthy();
    });

    it('offers nothing to give back once every backup of it is gone, and says the values are no longer kept', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: { ...OVER, putBack: undefined, putBackNotKept: 3 },
      });

      expect(screen.getByTestId('sync-removal-overwritten').textContent).toBe(
        '3 records of DEV-SANDBOX written over, their values from before no longer kept on this machine',
      );
      expect(screen.queryByTestId('sync-removal-remove')).toBeNull();
    });
  });

  describe('a run whose records a later run wrote again', () => {
    it('names the later run on the card and in the confirmation: remove it first', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: {
          ...KEPT,
          writtenAgain: [
            {
              runId: 'run-2',
              configName: 'Accounts nightly',
              startedAt: '2026-10-15T08:00:00.000Z',
              records: 2,
            },
          ],
        },
      });

      expect(screen.getByTestId('sync-removal-written-again').textContent).toMatch(
        /^2 records of this run were written again by Accounts nightly on 2026-10-15 \d\d:\d\d: delete that run's records first, or they read as changed since this one$/,
      );
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      expect(screen.getByTestId('sync-removal-confirm-written-again').textContent).toContain(
        "delete that run's records first",
      );
    });

    it('names a later Real-Time session as a session, which no configuration names', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: {
          ...KEPT,
          writtenAgain: [
            {
              runId: 'session-1',
              configName: '',
              startedAt: '2026-10-15T08:00:00.000Z',
              records: 1,
              realtime: true,
            },
          ],
        },
      });

      expect(screen.getByTestId('sync-removal-written-again').textContent).toMatch(
        /^1 record of this run was written again by a Real-Time session on 2026-10-15 \d\d:\d\d: delete that run's records first/,
      );
    });
  });

  describe('a delta run that deleted in the target what the source deleted', () => {
    const DELETED: SyncRunRemovalInfo = {
      ...KEPT,
      created: 0,
      left: [],
      deleted: 2,
      bringBack: [{ objectApiName: 'Contact', count: 2 }],
    };

    it('says what it deleted, and offers to bring it back from the recycle bin', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: DELETED });

      expect(screen.queryByTestId('sync-removal-created')).toBeNull();
      expect(screen.getByTestId('sync-removal-deleted').textContent).toBe(
        '2 records of DEV-SANDBOX deleted by the run, as the source had deleted them: its ' +
          'removal brings them back from the recycle bin while they are there',
      );
      expect(screen.getByTestId('sync-removal-remove').textContent).toBe(
        'Bring back what this run deleted',
      );
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      expect(screen.getByRole('dialog').textContent).toContain(
        'Brings back from the recycle bin of DEV-SANDBOX the records this run deleted',
      );
      expect(screen.getByTestId('sync-removal-bring-back-Contact').textContent).toBe(
        'Contact: 2 records to be brought back from the recycle bin',
      );
    });

    it('says what the org had deleted along with them, before and once they are back', () => {
      render(<SyncRunRemoval runId="run-1" />);
      const went = { objectApiName: 'Task', records: 2 };
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: { ...DELETED, bringBack: [{ objectApiName: 'Contact', count: 2, along: [went] }] },
      });

      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      expect(screen.getByTestId('sync-removal-bring-along-Contact').textContent).toBe(
        'Contact: with them comes back what DEV-SANDBOX had deleted along with them, whoever ' +
          'made it: Task: 2',
      );
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      answer('sync:remove', 'sync:remove:response', {
        result: {
          runId: 'run-1',
          status: 'success',
          includeChanged: false,
          finishedAt: '2026-10-14T09:00:00.000Z',
          objects: [],
          undeleted: [
            {
              objectApiName: 'Contact',
              planned: 2,
              undeleted: 2,
              alreadyBack: 0,
              goneForGood: 0,
              refused: 0,
              reasons: [],
              cameAlong: [
                { objectApiName: 'Task', planned: 2, back: 1 },
                { objectApiName: 'Event', planned: 1, back: 0, unread: 'timed out' },
              ],
            },
          ],
        },
        operationId: 'req-1',
      });

      expect(screen.getByTestId('sync-removal-undeleted-Contact').textContent).toBe(
        'Contact: 2 of 2 brought back from the recycle bin · back with them, of what DEV-SANDBOX ' +
          'had deleted along with them, whoever made it: Task: 1/2 · whether the Event records ' +
          'DEV-SANDBOX had deleted along with them came back could not be read (timed out)',
      );
    });

    it('counts apart those that do not come back, deleted before a record they hang from', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: {
          ...DELETED,
          deleted: 5,
          deletedNotComingBack: 3,
          bringBack: [
            { objectApiName: 'Contact', count: 2, notComingBack: 1 },
            { objectApiName: 'Case', count: 0, notComingBack: 2 },
          ],
        },
      });

      expect(screen.getByTestId('sync-removal-deleted-not-coming-back').textContent).toBe(
        'Not coming back: 3 of them, deleted before a record they hang from or name, which the ' +
          'run deleted too',
      );
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      expect(screen.getByTestId('sync-removal-bring-back-Contact').textContent).toBe(
        'Contact: 2 records to be brought back from the recycle bin',
      );
      expect(screen.getByTestId('sync-removal-not-coming-back-Contact').textContent).toBe(
        'Contact: 1 not coming back, deleted before a record it hangs from or names',
      );
      expect(screen.queryByTestId('sync-removal-bring-back-Case')).toBeNull();
      expect(screen.getByTestId('sync-removal-not-coming-back-Case').textContent).toBe(
        'Case: 2 not coming back, deleted before a record they hang from or name',
      );
      // Only those that may come back are counted by the button.
      expect(screen.getByRole('button', { name: 'Bring back 2 records' })).toBeTruthy();
    });

    it('says those it makes again under new Ids apart, and counts them with those it brings back', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: {
          ...DELETED,
          deleted: 4,
          deletedMadeAgain: 2,
          bringBack: [
            { objectApiName: 'Contact', count: 2 },
            { objectApiName: 'AccountContactRelation', count: 0, madeAgain: 2 },
          ],
        },
      });

      expect(screen.getByTestId('sync-removal-deleted-made-again').textContent).toBe(
        'To make again: 2 of them, relations of contacts to other accounts that Salesforce does ' +
          'not bring back. The removal makes each again under a new Id, with what the run kept of it.',
      );
      expect(screen.queryByTestId('sync-removal-deleted-not-coming-back')).toBeNull();
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      expect(screen.queryByTestId('sync-removal-bring-back-AccountContactRelation')).toBeNull();
      expect(
        screen.getByTestId('sync-removal-to-make-again-AccountContactRelation').textContent,
      ).toBe(
        'AccountContactRelation: 2 to be made again under new Ids, as Salesforce does not bring ' +
          'them back',
      );
      expect(screen.getByRole('button', { name: 'Bring back 4 records' })).toBeTruthy();
    });

    it('names no count to bring back where none comes back', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: {
          ...DELETED,
          deletedNotComingBack: 2,
          bringBack: [{ objectApiName: 'Case', count: 0, notComingBack: 2 }],
        },
      });
      fireEvent.click(screen.getByTestId('sync-removal-remove'));

      const dialog = screen.getByRole('dialog');
      expect(
        within(dialog).getByRole('button', { name: 'Bring back what this run deleted' }),
      ).toBeTruthy();
    });

    it('shows what the removal brought back, and what stays deleted with why', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: DELETED });
      confirmRemoval();

      answer('sync:remove', 'sync:remove:response', {
        result: {
          runId: 'run-1',
          status: 'partial',
          includeChanged: false,
          finishedAt: '2026-10-14T09:00:00.000Z',
          objects: [],
          undeleted: [
            {
              objectApiName: 'Contact',
              planned: 2,
              undeleted: 1,
              alreadyBack: 0,
              goneForGood: 1,
              refused: 0,
              reasons: [],
            },
            {
              objectApiName: 'AccountContactRelation',
              planned: 1,
              undeleted: 0,
              madeAgain: 1,
              alreadyBack: 0,
              goneForGood: 0,
              refused: 0,
              reasons: [],
            },
          ],
        },
        operationId: 'req-1',
      });

      expect(screen.queryByTestId('forge-removal-result')).toBeNull();
      expect(screen.getByTestId('sync-removal-undeleted-Contact').textContent).toBe(
        'Contact: 1 of 2 brought back from the recycle bin · gone for good, no longer in the ' +
          'recycle bin or never restored from it: 1',
      );
      expect(screen.getByTestId('sync-removal-undeleted-AccountContactRelation').textContent).toBe(
        'AccountContactRelation: 0 of 1 brought back from the recycle bin · made again under a ' +
          'new Id: 1',
      );
    });
  });

  it('names a job the org cannot be asked about, and asks for the removal again, typed, once told it has ended', () => {
    const JOB = '750000000000001AAA';
    render(<SyncRunRemoval runId="run-1" />);
    const kept = {
      info: { ...KEPT, left: [], deleted: 2, bringBack: [{ objectApiName: 'Contact', count: 2 }] },
    };
    answer('sync:removal:info', 'sync:removal:info:response', kept);
    confirmRemoval();
    answer('sync:remove', 'sync:remove:response', {
      result: {
        ...DONE,
        status: 'partial',
        objects: [],
        undeleted: [
          {
            objectApiName: 'Contact',
            planned: 2,
            undeleted: 0,
            alreadyBack: 0,
            goneForGood: 0,
            refused: 0,
            underway: 2,
            unreadJobs: [JOB],
            reasons: [`Bulk API job ${JOB}, which deletes them, could not be read back`],
          },
        ],
      },
      operationId: 'req-1',
    });

    expect(screen.getByTestId('unread-jobs').textContent).toContain(
      `SandForge could not read Bulk API job ${JOB} back from DEV-SANDBOX`,
    );
    const button = screen.getByTestId('unread-jobs-ended');
    expect(button.textContent).toBe('Ended: run the removal again');

    // It deletes: the org's name is typed again, and the word goes with it, once.
    fireEvent.click(button);
    expect(sentAll('sync:remove')).toHaveLength(1);
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sentAll('sync:remove').at(-1)?.payload).toEqual({
      runId: 'run-1',
      acceptUnreadJobs: [JOB],
    });
  });

  it('says every count a removal left of what it brought back and gave back, brought back first, each part under its heading', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        ...KEPT,
        created: 0,
        left: [],
        overwritten: 2,
        deleted: 2,
        putBack: [{ objectApiName: 'Account', count: 2 }],
        bringBack: [{ objectApiName: 'Contact', count: 2 }],
      },
    });
    confirmRemoval();

    answer('sync:remove', 'sync:remove:response', {
      result: {
        runId: 'run-1',
        status: 'partial',
        includeChanged: false,
        finishedAt: '2026-10-14T09:00:00.000Z',
        objects: [],
        undeleted: [
          {
            objectApiName: 'Contact',
            planned: 1234,
            undeleted: 1000,
            alreadyBack: 1,
            goneForGood: 2,
            refused: 3,
            notReached: 4,
            reasons: ['DUPLICATE_VALUE: a contact holds this external id'],
          },
          {
            objectApiName: 'Case',
            planned: 1,
            undeleted: 1,
            alreadyBack: 0,
            goneForGood: 0,
            refused: 0,
            reasons: [],
          },
        ],
        restored: [
          {
            objectApiName: 'Account',
            planned: 4321,
            restored: 2000,
            keptChanged: 1,
            alreadyGone: 2,
            refused: 3,
            notKept: 4,
            notReached: 5,
            restoredWithout: 6,
            reasons: ['Account.OwnerId: the owner is inactive'],
          },
        ],
      },
      operationId: 'req-1',
    });

    const undeleted = screen.getByRole('region', { name: 'What this run deleted in DEV-SANDBOX' });
    const restored = screen.getByRole('region', {
      name: 'What this run wrote over in DEV-SANDBOX',
    });
    expect(undeleted).toBe(screen.getByTestId('sync-removal-undeleted'));
    expect(restored).toBe(screen.getByTestId('sync-removal-restored'));
    expect(within(undeleted).getByRole('heading', { level: 4 }).textContent).toBe(
      'What this run deleted in DEV-SANDBOX',
    );
    expect(
      undeleted.compareDocumentPosition(restored) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByTestId('sync-removal-undeleted-Contact').textContent).toBe(
      'Contact: 1,000 of 1,234 brought back from the recycle bin · back in DEV-SANDBOX already: 1' +
        ' · gone for good, no longer in the recycle bin or never restored from it: 2' +
        ' · refused by DEV-SANDBOX: 3' +
        ' · not reached before the stop: 4' +
        'DUPLICATE_VALUE: a contact holds this external id',
    );
    // An object that left nothing says its count alone, with no list of reasons.
    expect(screen.getByTestId('sync-removal-undeleted-Case').textContent).toBe(
      'Case: 1 of 1 brought back from the recycle bin',
    );
    expect(
      within(screen.getByTestId('sync-removal-undeleted-Case')).queryByRole('list'),
    ).toBeNull();
    expect(screen.getByTestId('sync-removal-restored-Account').textContent).toBe(
      'Account: 2,000 of 4,321 given back their values from before the run' +
        ' · changed since the run, left as they are: 1 · no longer in DEV-SANDBOX: 2' +
        ' · refused by DEV-SANDBOX: 3 · values from before no longer kept (their backup was' +
        ' deleted from the Backups tab, or reached its retention): 4' +
        ' · not reached before the stop: 5' +
        " · given back but for fields DEV-SANDBOX no longer takes, which keep the run's values: 6" +
        'Account.OwnerId: the owner is inactive',
    );
  });

  it('keeps "keep their new values" off a run whose values an earlier removal gave back', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, overwritten: 2 },
    });

    fireEvent.click(screen.getByTestId('sync-removal-remove'));

    expect(screen.getByRole('dialog').textContent).not.toContain('keep their new values');
    expect(screen.getByRole('dialog').textContent).toContain(
      'Nothing it wrote over is given back now',
    );
  });

  describe('what the target runs as the run is taken back', () => {
    /**
     * A run that created accounts, wrote over contacts and deleted cases: a
     * trigger after a case's undelete, a flow on a contact's update, a
     * trigger before an account's delete, and a flow on an account's update
     * that no step of the removal makes.
     */
    const AUTOMATION: ForgeTargetAutomation = {
      objectsRead: ['Case', 'Contact', 'Account'],
      objects: [
        {
          objectApiName: 'Case',
          flows: [],
          triggers: [{ name: 'CaseRestore', events: ['afterUndelete'] }],
        },
        {
          objectApiName: 'Contact',
          flows: [
            {
              apiName: 'Contact_Audit',
              label: 'Contact audit',
              timing: 'afterSave',
              startsOn: 'update',
              condition: 'read',
              permissions: [],
            },
          ],
          triggers: [],
        },
        {
          objectApiName: 'Account',
          flows: [
            {
              apiName: 'Account_Update',
              label: 'Account update',
              timing: 'afterSave',
              startsOn: 'update',
              condition: 'read',
              permissions: [],
            },
          ],
          triggers: [{ name: 'AccountGuard', events: ['beforeDelete'] }],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 6,
    };
    const STEPS = {
      bringBack: ['Case'],
      giveBack: ['Contact'],
      setToDraft: [],
      delete: ['ContentDocument', 'Account'],
    };

    it('asks for it by the run alone as the confirmation opens, and lists it step by step before the org name is typed', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
      expect(sentAll('sync:remove:automation')).toEqual([]);

      fireEvent.click(screen.getByTestId('sync-removal-remove'));

      expect(sentAll('sync:remove:automation').pop()?.payload).toEqual({ runId: 'run-1' });
      expect(screen.getByTestId('sync-removal-automation-loading').textContent).toBe(
        'Reading what DEV-SANDBOX runs as the removal deletes or gives back records…',
      );
      answer('sync:remove:automation', 'sync:remove:automation:response', {
        runId: 'run-1',
        automation: AUTOMATION,
        steps: STEPS,
      });

      const section = screen.getByTestId('sync-removal-automation');
      expect(within(section).getByRole('heading').textContent).toBe(
        'What DEV-SANDBOX runs as the removal deletes or gives back records',
      );
      expect(
        within(section)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual([
        'Case: Apex trigger: CaseRestore · after undelete, as the removal brings it back from the recycle bin',
        'Contact: Flow: Contact audit · as the removal gives it back its values from before the run',
        'Account: Apex trigger: AccountGuard · before delete',
      ]);
      expect(screen.getByTestId('sync-removal-automation-bringBack-Case')).toBeTruthy();
      expect(sentAll('sync:remove')).toEqual([]);
    });

    it('reads what fires on what the sweep’s list takes, and on the run’s objects alone once it is unticked', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      fireEvent.click(screen.getByTestId('sync-removal-sweep-toggle'));
      answer('sync:remove:sweep', 'sync:remove:sweep:response', {
        runId: 'run-1',
        listing: {
          looked: ['Account', 'Asset', 'Task'],
          found: [
            {
              objectApiName: 'Asset',
              count: 1,
              names: [],
              classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
            },
            {
              objectApiName: 'Task',
              count: 1,
              names: [],
              classes: { made: 0, madeOver: 0, late: 1, untied: 0 },
            },
          ],
          unread: [],
          handWork: [],
          late: [{ objectApiName: 'Task', count: 1 }],
          untied: { objects: [] },
        },
      });

      expect(sentAll('sync:remove:automation').pop()?.payload).toEqual({
        runId: 'run-1',
        sweptObjects: ['Asset'],
      });

      fireEvent.click(screen.getByTestId('forge-sweep-late-tick'));
      expect(sentAll('sync:remove:automation').pop()?.payload).toEqual({
        runId: 'run-1',
        sweptObjects: ['Asset', 'Task'],
      });

      fireEvent.click(screen.getByTestId('sync-removal-sweep-toggle'));
      expect(sentAll('sync:remove:automation').pop()?.payload).toEqual({ runId: 'run-1' });
    });

    /** The same read, the contact's flow quiet for a user holding a bypass a set of the target holds. */
    const MUTABLE: ForgeTargetAutomation = {
      ...AUTOMATION,
      objects: AUTOMATION.objects.map((object) =>
        object.objectApiName === 'Contact'
          ? {
              ...object,
              flows: object.flows.map((flow) => ({
                ...flow,
                permissions: [{ name: 'Skip_Audit', bypass: true, held: false }],
              })),
            }
          : object,
      ),
      bypassGrants: [
        {
          permission: 'Skip_Audit',
          permissionSets: [{ name: 'Audit_Bypass', label: 'Audit bypass', grants: 1 }],
        },
      ],
    };

    it('offers the box that mutes it only once a set silences something a step fires', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      answer('sync:remove:automation', 'sync:remove:automation:response', {
        runId: 'run-1',
        automation: AUTOMATION,
        steps: STEPS,
      });
      expect(screen.queryByTestId('sync-removal-automation-mute')).toBeNull();
      cleanup();

      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      answer('sync:remove:automation', 'sync:remove:automation:response', {
        runId: 'run-1',
        automation: MUTABLE,
        steps: STEPS,
      });

      expect(screen.getByTestId('sync-removal-automation-mute-silenced-Contact').textContent).toBe(
        'Contact: Flow: Contact audit · bypass Skip_Audit',
      );
      // The trigger after the case's undelete and before the account's delete still run.
      expect(screen.getByTestId('sync-removal-automation-mute-still-runs').textContent).toContain(
        'Case: Apex trigger: CaseRestore',
      );
      expect(screen.getByTestId('sync-removal-automation-mute-still-runs').textContent).toContain(
        'Account: Apex trigger: AccountGuard',
      );
    });

    it('sends the removal muted once ticked, and unmuted otherwise', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
      confirmRemoval();
      expect(sentAll('sync:remove').pop()?.payload).toEqual({ runId: 'run-1' });
      cleanup();

      mockPostMessage.mockClear();
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
      fireEvent.click(screen.getByTestId('sync-removal-remove'));
      answer('sync:remove:automation', 'sync:remove:automation:response', {
        runId: 'run-1',
        automation: MUTABLE,
        steps: STEPS,
      });
      fireEvent.click(screen.getByTestId('sync-removal-automation-mute-toggle'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sentAll('sync:remove').pop()?.payload).toEqual({
        runId: 'run-1',
        muteAutomation: true,
      });
    });

    it('says nothing fires when nothing does', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
      fireEvent.click(screen.getByTestId('sync-removal-remove'));

      answer('sync:remove:automation', 'sync:remove:automation:response', {
        runId: 'run-1',
        automation: { ...AUTOMATION, objects: [] },
        steps: STEPS,
      });

      expect(screen.getByTestId('sync-removal-automation-none').textContent).toBe(
        'Nothing DEV-SANDBOX automates runs as the removal deletes or gives back records.',
      );
    });

    it('says the read failed, and reads again when asked', () => {
      render(<SyncRunRemoval runId="run-1" />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: KEPT });
      fireEvent.click(screen.getByTestId('sync-removal-remove'));

      answer('sync:remove:automation', 'sync:remove:automation:error', {
        message: 'INVALID_SESSION_ID',
        code: 'AUTOMATION_ERROR',
        retryable: true,
      });

      expect(screen.getByTestId('sync-removal-automation-error').textContent).toBe(
        'What DEV-SANDBOX runs as the removal deletes or gives back records could not be read: INVALID_SESSION_ID',
      );
      const asked = sentAll('sync:remove:automation').length;
      fireEvent.click(screen.getByTestId('sync-removal-automation-read-again'));
      expect(sentAll('sync:remove:automation')).toHaveLength(asked + 1);
    });
  });

  it('says which encrypted fields it could not keep, read masked', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, notKeptEncrypted: ['Contact.Tax__c'] },
    });

    expect(screen.getByTestId('sync-removal-not-kept-encrypted').textContent).toBe(
      "Not kept, encrypted: Contact.Tax__c. The run's user cannot view encrypted data, and read " +
        'their values from before masked: a removal leaves them as the run wrote them.',
    );
  });

  it('gives the org’s words when it would not say whether the run’s user views them', () => {
    render(<SyncRunRemoval runId="run-1" />);
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: { ...KEPT, notKeptEncrypted: ['Contact.Tax__c'], encryptedUnread: 'ECONNRESET' },
    });

    expect(screen.getByTestId('sync-removal-not-kept-encrypted').textContent).toBe(
      "Not kept, encrypted: Contact.Tax__c. Whether the run's user can view encrypted data could " +
        'not be read (ECONNRESET), and their values from before may have been masks: a removal ' +
        'leaves them as the run wrote them.',
    );
  });

  describe('a run whose removal found what it created gone, a rewind having deleted it', () => {
    /** Its removal at 11:00 found it all gone: nothing is left. */
    const REMOVED: SyncRunRemovalInfo = {
      ...KEPT,
      left: [],
      removed: {
        removedAt: '2026-10-14T11:00:00.000Z',
        deleted: 0,
        alreadyGone: 3,
        kept: 0,
        refused: 0,
      },
      createdByObject: KEPT.left,
    };
    /** The rewind that deleted it ended at 10:10, and was undone at `undoneAt`. */
    const rewound = (undoneAt: string): RewoundMark => ({
      kind: 'rewound',
      rewindId: 'rw-20261014-100000-aaaa',
      checkpointId: 'ck-20261014-070000-aaaa',
      checkpointName: 'Before UAT',
      at: '2026-10-14T10:10:00.000Z',
      leftSome: false,
      undoneAt,
      outside: [],
    });

    it('says the undo brought it back after the removal, and removes it all again, the automation read on it all', () => {
      render(<SyncRunRemoval runId="run-1" rewound={rewound('2026-10-14T12:00:00.000Z')} />);
      answer('sync:removal:info', 'sync:removal:info:response', { info: REMOVED });

      expect(screen.getByTestId('sync-removal-back').textContent).toMatch(
        /^Its records came back with the undo of .*, after its removal$/,
      );
      const again = screen.getByTestId('sync-removal-remove-again');
      expect(again.textContent).toBe('Delete again');
      fireEvent.click(again);

      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByTestId('sync-removal-again-note').textContent).toContain(
        'they read as changed since the run, and stay unless you also delete the records changed since',
      );
      expect(within(dialog).getByTestId('forge-removal-plan-Account').textContent).toBe(
        'Account: 2 records',
      );
      expect(within(dialog).queryByTestId('forge-removal-left-by')).toBeNull();
      expect(sentAll('sync:remove:automation').pop()?.payload).toEqual({
        runId: 'run-1',
        again: true,
      });
      fireEvent.click(screen.getByTestId('sync-removal-include-changed'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sentAll('sync:remove').pop()?.payload).toEqual({
        runId: 'run-1',
        includeChanged: true,
        again: true,
      });
    });

    it('offers nothing again when the undo came before the removal', () => {
      render(<SyncRunRemoval runId="run-1" rewound={rewound('2026-10-14T10:30:00.000Z')} />);
      answer('sync:removal:info', 'sync:removal:info:response', {
        info: { ...REMOVED, removed: { ...REMOVED.removed!, deleted: 3, alreadyGone: 0 } },
      });

      expect(screen.queryByTestId('sync-removal-back')).toBeNull();
      expect(screen.queryByTestId('sync-removal-remove-again')).toBeNull();
      expect(screen.queryByTestId('sync-removal-remove')).toBeNull();
    });
  });
});
