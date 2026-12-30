import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../../i18n';
import fr from '../../../i18n/locales/fr.json';
import { EmptyOutcome, type EmptyOutcomeProps } from './EmptyOutcome';
import { RUN_ID, runResultOf, undoResultOf } from './testing/emptyAnswers';

vi.mock('../../../hooks/useOperationProgress', () => ({
  useOperationProgress: () => ({
    getProgress: (operationId: string) =>
      operationId === 'req-1'
        ? {
            operationId,
            percentage: 40,
            processedRecords: 0,
            totalRecords: 0,
            currentStep: 'Contact: 10 of about 25 settled',
          }
        : undefined,
  }),
}));

const ended = { loading: false, requestId: 'req-1', error: null, errorCode: null };

function renderOutcome(props: Partial<EmptyOutcomeProps> = {}) {
  const handlers = {
    onStop: vi.fn(),
    onUndo: vi.fn(),
    onPreviewAgain: vi.fn(),
    onDone: vi.fn(),
  };
  render(
    <EmptyOutcome
      orgId="org-1"
      orgName="dev"
      kind="run"
      state={ended}
      run={null}
      undo={null}
      stopRequested={false}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

describe('EmptyOutcome', () => {
  it('says what a run under way is doing, and stops it', () => {
    const { onStop } = renderOutcome({ state: { ...ended, loading: true } });
    expect(screen.getByTestId('empty-outcome-title')).toHaveTextContent('Emptying dev');
    expect(screen.getByTestId('empty-outcome-step')).toHaveTextContent(
      'Contact, settled: 10 of about 25',
    );
    fireEvent.click(screen.getByTestId('empty-outcome-stop'));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('says what it is doing in the interface language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      renderOutcome({ state: { ...ended, loading: true } });
      expect(screen.getByTestId('empty-outcome-step').textContent).toBe(
        'Contact, traités : 10 sur environ 25',
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says a stop asked for, and asks it no more', () => {
    renderOutcome({ state: { ...ended, loading: true }, stopRequested: true });
    // Off, and still under the keyboard that pressed it: the emptying goes on.
    const stop = screen.getByTestId('empty-outcome-stop');
    expect(stop).toHaveAttribute('aria-disabled', 'true');
    expect(stop).toBeEnabled();
    expect(screen.getByTestId('empty-outcome-stopping')).toHaveTextContent('dev');
  });

  it('says what the run did with each object, and offers its Undo', () => {
    const { onUndo } = renderOutcome({ run: runResultOf() });
    expect(screen.getByTestId('empty-outcome-title')).toHaveTextContent('dev emptied');
    expect(screen.getByTestId('empty-result-totals')).toHaveTextContent('143 deleted');
    expect(screen.getByTestId('empty-result-pass-Account')).toHaveTextContent('Account118020');
    fireEvent.click(screen.getByTestId('empty-result-undo'));
    expect(onUndo).toHaveBeenCalledWith(RUN_ID);
  });

  it('says why there is no Undo after a delete for good', () => {
    renderOutcome({
      run: runResultOf({ hard: true, undo: { offered: false, why: 'hard' } }),
    });
    expect(screen.queryByTestId('empty-result-undo')).toBeNull();
    expect(screen.getByTestId('empty-result-no-undo')).toHaveTextContent(
      'Undo is not possible: this emptying deleted for good.',
    );
    expect(screen.getByTestId('empty-result-totals')).toHaveTextContent('143 deleted for good');
  });

  it('names the org words for each record refused, and what was made since', () => {
    renderOutcome({
      run: runResultOf({
        status: 'partial',
        passes: [
          {
            objectApiName: 'Account',
            planned: 120,
            deleted: 118,
            gone: 0,
            refused: 2,
            madeSince: 3,
            reasons: ['DELETE_FAILED: a Case still names it in AccountId'],
          },
        ],
      }),
    });
    expect(screen.getByTestId('empty-outcome-title')).toHaveTextContent('dev emptied in part');
    expect(screen.getByTestId('empty-result-pass-Account')).toHaveTextContent(
      '3 records made since the simulation are left as they are',
    );
    expect(screen.getByTestId('empty-result-pass-Account')).toHaveTextContent(
      'DELETE_FAILED: a Case still names it in AccountId',
    );
  });

  it('counts together what was made and changed since of an object with no creation date', () => {
    renderOutcome({
      run: runResultOf({
        passes: [
          {
            objectApiName: 'Badge__c',
            planned: 4,
            deleted: 4,
            gone: 0,
            refused: 0,
            madeSince: 1,
            datedBy: 'SystemModstamp',
            reasons: [],
          },
        ],
      }),
    });
    expect(screen.getByTestId('empty-result-pass-Badge__c')).toHaveTextContent(
      '1 record made or changed since the simulation is left as it is',
    );
  });

  it('says what an undo brought back and what the bin no longer held', () => {
    renderOutcome({ kind: 'undo', undo: undoResultOf() });
    expect(screen.getByTestId('empty-outcome-title')).toHaveTextContent(
      'Part of what the emptying deleted is back in dev',
    );
    expect(screen.getByTestId('empty-undo-object-Account')).toHaveTextContent(
      '110 of 118 brought back. 8 not in the recycle bin any more.',
    );
    expect(screen.queryByTestId('empty-undo-previewed-lost')).toBeNull();
  });

  it('names what its simulation said no undo would bring back, which no undelete names', () => {
    renderOutcome({
      kind: 'undo',
      undo: {
        ...undoResultOf(),
        previewedLost: [
          {
            objectApiName: 'Opportunity',
            field: 'Pricebook2Id',
            parent: 'Pricebook2',
            reason: 'restricted',
            records: { records: 1 },
          },
          { objectApiName: 'OrderItem', reason: 'notRestorable', records: { records: 0 } },
        ],
      },
    });
    const lost = screen.getByTestId('empty-undo-previewed-lost');
    expect(lost).toHaveTextContent('Not brought back, as the simulation said Undo could not');
    expect(lost).toHaveTextContent('1 Opportunity: deleted before Pricebook2');
    expect(lost).not.toHaveTextContent('OrderItem');
  });

  it('says its notes and its reasons in the interface language, the words of the org as they came', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      const run = runResultOf({
        status: 'partial',
        hardRefused:
          'Records cannot be deleted for good through this connection: nothing was sent.',
        notes: ['The host says it in English.'],
        passes: [
          {
            objectApiName: 'Account',
            planned: 2,
            deleted: 0,
            gone: 0,
            refused: 2,
            reasons: ['The org gave no answer for it.', 'DELETE_FAILED: held by a Case'],
          },
        ],
      });
      renderOutcome({
        run,
        notices: [
          {
            code: 'EMPTY_JOURNAL_UNWRITTEN',
            params: { reason: 'ENOSPC' },
            message: 'The host says it in English.',
          },
        ],
      });
      expect(screen.getByTestId('empty-result-notes').textContent).toBe(
        "Le journal de ce vidage n'a pas pu être écrit (ENOSPC) : il s'est arrêté là, pour que son annulation ne manque rien de ce qu'il a supprimé.",
      );
      const account = screen.getByTestId('empty-result-pass-Account');
      expect(account).toHaveTextContent("L'org n'a donné aucune réponse pour lui.");
      expect(account).toHaveTextContent('DELETE_FAILED: held by a Case');
      expect(
        screen.getByText(/Cette connexion ne permet pas de supprimer définitivement/),
      ).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says the notes and the reasons of an undo in the interface language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      const undo = undoResultOf();
      renderOutcome({
        kind: 'undo',
        undo: {
          ...undo,
          objects: [
            {
              ...undo.objects[0],
              reasons: [
                'No longer in the recycle bin, nor in the org: emptied from the bin, or pushed out of it.',
              ],
            },
          ],
        },
        notices: [
          {
            code: 'UNDO_STATUSES_GIVEN_BACK',
            params: { object: 'Order', count: 2, formatted: 2 },
            message: 'The host says it in English.',
          },
        ],
      });
      expect(screen.getByTestId('empty-undo-notes').textContent).toBe(
        "Order : 2 enregistrements remis en Brouillon pour la suppression ont retrouvé le statut qu'ils avaient avant elle.",
      );
      expect(screen.getByTestId('empty-undo-object-Account')).toHaveTextContent(
        "Plus dans la corbeille, ni dans l'org",
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says a stop before anything was deleted, and a refusal in its words', () => {
    renderOutcome({ state: { ...ended, error: 'Stopped.', errorCode: 'CANCELLED' } });
    expect(screen.getByTestId('empty-outcome-stopped-nothing')).toHaveTextContent(
      'It was stopped before anything was deleted.',
    );
  });

  it('shows the extension refusal with its code', () => {
    renderOutcome({
      state: {
        ...ended,
        error: 'dev changed since the preview, beyond what was confirmed.',
        errorCode: 'ORG_CHANGED',
      },
    });
    expect(screen.getByTestId('empty-outcome-title')).toHaveTextContent(
      'The emptying of dev was refused',
    );
    expect(screen.getByTestId('empty-outcome-error')).toHaveTextContent(
      'dev changed since the preview',
    );
  });
});
