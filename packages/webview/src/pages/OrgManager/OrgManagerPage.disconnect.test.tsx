import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { sandboxOrg } from '../../hooks/testing/hostDouble';
import { useOrgStore } from '../../stores/useOrgStore';
import { OrgManagerPage } from './OrgManagerPage';

/*
 * What a disconnection says of the checkpoints it deletes, over the page's own
 * requests: each answer is the one the extension sends, on the channel it
 * sends it.
 */
const host = await vi.hoisted(async () =>
  (await import('../../hooks/testing/hostDouble')).createHostDouble(),
);
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

const CHECKPOINTS = ['ck-20261020-140512-a1b2', 'ck-20261021-140512-a1b2'];

/** Ask for the disconnection, its backups and checkpoints listed, and tick what goes with it. */
const disconnectWith = (...boxes: string[]): void => {
  fireEvent.click(screen.getByText('Disconnect'));
  host.answerLast('backup:list', 'backup:list:result', { backups: [{ operationId: 'bk-1' }] });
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

beforeAll(() => {
  // jsdom draws no modal dialog of its own.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
});

beforeEach(() => {
  host.clear();
  useOrgStore.setState({ orgs: [sandboxOrg('org-1', 'uat')], selectedOrgId: null });
  render(<OrgManagerPage />);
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

      expect(said()).toBe(
        "Des points de contrôle de uat sont toujours sur cette machine : une exécution s'en " +
          "sert. Reconnectez l'org une fois qu'elle est terminée pour les supprimer.",
      );
    } finally {
      await act(() => i18n.changeLanguage('en').then(() => undefined));
    }
  });
});
