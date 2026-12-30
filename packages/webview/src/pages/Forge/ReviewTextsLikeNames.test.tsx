import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import '../../i18n';
import { ReviewTextsLikeNames } from './ReviewTextsLikeNames';
import type { ForgeTextsLikeNamesState } from './useForgeTextsLikeNames';

const mocks = vi.hoisted(() => ({ mode: 'everything' }));
vi.mock('../../stores/useForgeStore', () => ({
  useForgeStore: (selector: (s: unknown) => unknown) =>
    selector({ config: { anonymizationMode: mocks.mode } }),
}));

const READ: ForgeTextsLikeNamesState = {
  pending: false,
  error: null,
  fields: [
    { objectApiName: 'Case', fieldApiName: 'Referred_By__c', count: 12, rows: 200 },
    { objectApiName: 'Case', fieldApiName: 'Subject', count: 1, rows: 200 },
  ],
  rows: 240,
  refused: [
    { objectApiName: 'Task', message: 'INSUFFICIENT_ACCESS' },
    { objectApiName: 'Event', message: 'INSUFFICIENT_ACCESS' },
  ],
  notRead: ['Asset'],
};

const shown = (state: Partial<ForgeTextsLikeNamesState>, mode = 'everything'): void => {
  mocks.mode = mode;
  render(<ReviewTextsLikeNames read={{ ...READ, ...state }} />);
};

describe('ReviewTextsLikeNames', () => {
  it('names each text that reads as a name by its count, and says how to cover one', () => {
    shown({});
    expect(screen.getByTestId('texts-like-names-found').textContent).toContain(
      '2 text fields hold values that read as a first and last name, and no rule replaces them. ' +
        'The clone replaces there the names of the people it copies or its records point at; ' +
        'anyone else’s goes to the target as it is:',
    );
    expect(screen.getByTestId('texts-like-names-Case.Referred_By__c').textContent).toContain(
      'Case.Referred_By__c 12 of 200 rows read',
    );
    expect(screen.getByTestId('texts-like-names').textContent).toContain(
      'classify it as personal in Setup (Compliance Categorization), then discover again',
    );
    expect(screen.queryByTestId('texts-like-names-none')).toBeNull();
  });

  it('says the mode standard copies them as they are, the names of the run’s people too', () => {
    shown({}, 'standard');
    expect(screen.getByTestId('texts-like-names-found').textContent).toContain(
      'the clone copies them as they are.',
    );
  });

  it('says what the org refused once for each answer, and the objects not read', () => {
    shown({ fields: [] });
    expect(screen.getAllByTestId('texts-like-names-refused')).toHaveLength(1);
    expect(screen.getByTestId('texts-like-names-refused').textContent).toContain(
      'Texts not read for Task, Event: INSUFFICIENT_ACCESS.',
    );
    expect(screen.getByTestId('texts-like-names-not-read').textContent).toContain('Asset');
    expect(screen.getByTestId('texts-like-names-none').textContent).toContain(
      'In the 240 rows read',
    );
  });

  it('says it is reading, why it could not, and nothing of rows it did not read', () => {
    shown({ pending: true });
    expect(screen.getByRole('status').textContent).toContain('Reading which texts');
    shown({ error: 'TIMEOUT' });
    expect(screen.getByTestId('texts-like-names-error').textContent).toContain('TIMEOUT');
    shown({ fields: [], rows: 0, refused: [], notRead: [] });
    expect(screen.queryByTestId('texts-like-names-none')).toBeNull();
  });
});
