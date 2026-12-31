import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { RealTimePublishingObject } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { ObjectsGoingAlong, RecordsGoingAlong } from './GoesAlong';

const account = (along: Partial<RealTimePublishingObject>): RealTimePublishingObject => ({
  objectApiName: 'Account',
  channel: 'ChangeEvents',
  inTarget: true,
  externalIdFields: [],
  syncConfigs: [],
  ...along,
});

describe('ObjectsGoingAlong', () => {
  it('says why the target could not tell, with one full stop', () => {
    render(<ObjectsGoingAlong object={account({ goesAlongUnread: 'The call was cut.' })} />);

    expect(screen.getByTestId('cdc-goes-along-Account').textContent).toBe(
      'What the target would delete along with a record of Account could not be read (The call ' +
        'was cut): more may be deleted than the record itself.',
    );
  });

  it('says nothing of an object nothing goes along with', () => {
    render(<ObjectsGoingAlong object={account({})} />);

    expect(screen.queryByTestId('cdc-goes-along-Account')).toBeNull();
  });
});

describe('RecordsGoingAlong', () => {
  afterEach(async () => {
    await act(() => i18n.changeLanguage('en'));
  });

  it('counts what goes with one deletion as French writes it', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(() => i18n.changeLanguage('fr'));
    render(
      <RecordsGoingAlong
        deletions={[{ goesAlong: [{ objectApiName: 'Contact', records: 1200 }] }]}
      />,
    );

    expect(screen.getByTestId('held-goes-along').textContent?.replace(/\s/g, ' ')).toBe(
      'Avec lui, la cible supprimerait aussi ce qui lui était rattaché quand la modification a ' +
        "été retenue, quel qu'en soit l'auteur : Contact : 1 200.",
    );
  });

  it('says why what goes with one of several could not be counted, beside what goes with the others', () => {
    render(
      <RecordsGoingAlong
        deletions={[
          { goesAlong: [{ objectApiName: 'Task', records: 1 }] },
          { goesAlongUnread: 'REQUEST_LIMIT_EXCEEDED' },
        ]}
      />,
    );

    expect(screen.getByTestId('held-goes-along').textContent).toBe(
      'With the records it deletes, the target also deletes what hangs from them there, whoever ' +
        'made it (Task).What hangs in the target from what is deleted could not all be read ' +
        '(REQUEST_LIMIT_EXCEEDED): more may be deleted than is said.',
    );
  });

  it('says nothing of a deletion nothing goes along with', () => {
    render(<RecordsGoingAlong deletions={[{}]} />);

    expect(screen.queryByTestId('held-goes-along')).toBeNull();
  });
});
