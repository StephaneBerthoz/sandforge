import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { sandboxOrg } from '../../hooks/testing/hostDouble';
import { loadRefusalWords } from '../../hooks/useRefusalText';
import { useOrgStore } from '../../stores/useOrgStore';
import { OrgManagerPage } from './OrgManagerPage';

/*
 * What a disconnection says of the backups and checkpoints it deletes, over
 * the page's own requests: each answer is the one the extension sends, on the
 * channel it sends it.
 */
const host = await vi.hoisted(async () =>
  (await import('../../hooks/testing/hostDouble')).createHostDouble(),
);
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

const CHECKPOINTS = ['ck-20261020-140512-a1b2', 'ck-20261021-140512-a1b2'];

/** Past the thirty seconds a request waits for its answer. */
const waitOut = (): void => {
  act(() => {
    vi.advanceTimersByTime(31_000);
  });
};

/** What `backup:list` answers of the org. */
let backups: Array<{ operationId: string; awaitedBy?: unknown }> = [];

/** Ask for the disconnection, its backups and checkpoints listed, and tick what goes with it. */
const disconnectWith = (...boxes: string[]): void => {
  fireEvent.click(screen.getByText('Disconnect'));
  host.answerLast('backup:list', 'backup:list:result', { backups });
  host.answerLast('checkpoint:list', 'checkpoint:list:response', {
    checkpoints: CHECKPOINTS.map((checkpointId) => ({ checkpointId })),
  });
  for (const box of boxes) fireEvent.click(screen.getByTestId(box));
  // Only what deletes something of this machine asks for the org's name.
  const word = screen.queryByTestId('danger-input');
  if (word) fireEvent.change(word, { target: { value: 'uat' } });
  fireEvent.click(screen.getByTestId('danger-confirm-btn'));
};

/** What the page says of a disconnection that did not do all it was asked. */
const said = (): string | undefined =>
  screen.queryByTestId('org-disconnect-error')?.textContent ?? undefined;

beforeAll(async () => {
  // Fetched here, on real timers: the page is drawn under fake ones.
  await loadRefusalWords();
  // jsdom draws no modal dialog of its own.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
});

beforeEach(() => {
  backups = [{ operationId: 'bk-1' }];
  vi.useFakeTimers();
  host.clear();
  useOrgStore.setState({ orgs: [sandboxOrg('org-1', 'uat')], selectedOrgId: null });
  render(<OrgManagerPage />);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('an org disconnected', () => {
  it('is not said to be connected still when no answer came: the list, read again, says it', () => {
    disconnectWith();
    const lists = host.sent('org:list').length;

    waitOut();

    expect(said()).toBe(
      'SandForge did not say in time whether uat was disconnected. ' +
        'The list, read again, shows it if it still is connected.',
    );
    expect(host.sent('org:list').length).toBe(lists + 1);
  });
});

describe('the backups deleted with an org', () => {
  it('say nothing once the extension answered it deleted them, however long after', () => {
    disconnectWith('disconnect-delete-backups');
    host.answerLast('backup:delete', 'backup:delete:result', { orgId: 'org-1', deleted: ['bk-1'] });
    host.answerLast('org:disconnect', 'org:statusChanged', {
      orgId: 'org-1',
      status: 'disconnected',
    });
    expect(said()).toBeUndefined();

    waitOut();

    expect(said()).toBeUndefined();
  });

  it('go once a second box accepts what that costs a masking that stopped, which the question waits for', () => {
    const awaitedBy = { id: 'mask-1', templateId: 'tpl-1', objects: ['Contact'], resume: {} };
    backups = [{ operationId: 'mask-1-snapshot', awaitedBy }];
    disconnectWith('disconnect-delete-backups');
    expect(host.sent('backup:delete')).toEqual([]);
    expect(host.sent('org:disconnect')).toEqual([]);

    fireEvent.click(screen.getByTestId('disconnect-accept-awaited'));
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(host.sent('backup:delete').map((asked) => asked.payload)).toEqual([
      { orgId: 'org-1', acceptWaitingMasking: true },
    ]);
    expect(host.sent('org:disconnect')).toHaveLength(1);
  });

  it('are said still on this machine, with why, when the extension refused to delete them', () => {
    disconnectWith('disconnect-delete-backups');
    host.answerLast('backup:delete', 'dataops:error', {
      message: 'EACCES: permission denied, unlink',
      code: 'UNKNOWN',
    });

    expect(said()).toBe(
      'The backups of uat are still on this machine: EACCES: permission denied, unlink',
    );
  });

  it('are not said to be there still when no answer came: nobody knows', () => {
    disconnectWith('disconnect-delete-backups');
    host.answerLast('org:disconnect', 'org:statusChanged', {
      orgId: 'org-1',
      status: 'disconnected',
    });

    waitOut();

    expect(said()).toBe(
      'SandForge did not say whether the backups of uat were deleted from this machine. ' +
        'Connect the org again to see those left.',
    );
  });
});

describe('the checkpoints deleted with an org', () => {
  it('say nothing of one that was gone already', () => {
    disconnectWith('disconnect-delete-checkpoints');
    host.answerLast('checkpoint:delete', 'checkpoint:delete:response', {
      deleted: [CHECKPOINTS[0]],
    });

    expect(said()).toBeUndefined();
  });

  it('say the one a run is using stays, the others deleted', () => {
    disconnectWith('disconnect-delete-checkpoints');
    host.answerLast('checkpoint:delete', 'checkpoint:delete:response', {
      deleted: [CHECKPOINTS[0]],
      busy: [CHECKPOINTS[1]],
    });

    expect(said()).toBe(
      'Checkpoints of uat are still on this machine: a run is using them. ' +
        'Connect the org again once it has ended to delete them.',
    );
  });

  it('say a run is using them in the language of the page, when it holds them all', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(() => i18n.changeLanguage('fr').then(() => undefined));
    try {
      fireEvent.click(screen.getByText('Déconnecter'));
      host.answerLast('backup:list', 'backup:list:result', { backups: [] });
      host.answerLast('checkpoint:list', 'checkpoint:list:response', {
        checkpoints: CHECKPOINTS.map((checkpointId) => ({ checkpointId })),
      });
      fireEvent.click(screen.getByTestId('disconnect-delete-checkpoints'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'uat' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      host.answerLast('checkpoint:delete', 'checkpoint:error', {
        message: 'The checkpoint was not deleted: a rewind is writing to uat.',
        code: 'RUN_WRITING',
      });

      // The words of the refusal came before: what is left is to say them.
      await act(async () => {
        await loadRefusalWords();
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(said()).toBe(
        "Des points de contrôle de uat sont toujours sur cette machine : une exécution s'en " +
          "sert. Reconnectez l'org une fois qu'elle est terminée pour les supprimer.",
      );
    } finally {
      await act(() => i18n.changeLanguage('en').then(() => undefined));
    }
  });

  it('are not said to be there still when no answer came: nobody knows', () => {
    disconnectWith('disconnect-delete-checkpoints');
    host.answerLast('org:disconnect', 'org:statusChanged', {
      orgId: 'org-1',
      status: 'disconnected',
    });

    waitOut();

    expect(said()).toBe(
      'SandForge did not say whether the checkpoints of uat were deleted from this machine. ' +
        'Connect the org again to see those left.',
    );
  });
});
