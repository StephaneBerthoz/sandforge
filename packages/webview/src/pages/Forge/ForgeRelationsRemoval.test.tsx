import { render, screen } from '@testing-library/react';
import type { ForgeRelationsGivenBack, ForgeUndoMark } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import {
  ForgeRelationsEmptied,
  ForgeRelationsToEmpty,
  markOfRelationsAlone,
  relationsMarkPart,
  relationsToEmptyOf,
} from './ForgeRelationsRemoval';

const FILLED = { records: 2, relations: [{ id: '07k000000000001AAA', fields: ['Roles'] }] };
const mark = (overrides: Partial<ForgeUndoMark> = {}): ForgeUndoMark => ({
  removedAt: '2026-12-29T10:00:00.000Z',
  deleted: 0,
  alreadyGone: 0,
  kept: 0,
  refused: 0,
  ...overrides,
});
const said = (overrides: Partial<ForgeRelationsGivenBack> = {}): ForgeRelationsGivenBack => ({
  planned: 2,
  givenBack: 2,
  alreadyEmpty: 0,
  keptChanged: 0,
  refused: 0,
  reasons: [],
  ...overrides,
});

describe('relationsToEmptyOf', () => {
  it('counts what a run’s entry, or its kept plan, has left to empty, and every one when asked again', () => {
    const directRelations = { records: 3, given: 3, filled: FILLED };
    expect(relationsToEmptyOf({ directRelations })).toBe(2);
    expect(relationsToEmptyOf({ relationsFilled: FILLED, undo: mark({ relationsLeft: 1 }) })).toBe(
      1,
    );
    expect(relationsToEmptyOf({ directRelations, undo: mark({ relationsLeft: 0 }) })).toBe(0);
    expect(relationsToEmptyOf({ directRelations, undo: mark({ relationsLeft: 0 }) }, true)).toBe(2);
    expect(relationsToEmptyOf({})).toBe(0);
    expect(relationsToEmptyOf(null)).toBe(0);
  });
});

describe('ForgeRelationsToEmpty', () => {
  it('says how many are emptied again and that none is deleted, and nothing of a run that filled none', () => {
    const { rerender, container } = render(<ForgeRelationsToEmpty count={2} org="DEV" />);
    expect(screen.getByTestId('forge-removal-relations').textContent).toBe(
      'AccountContactRelation: 2 relations of contacts DEV already held are emptied again of the ' +
        'fields the run filled, and none is deleted. One changed since the run is left as it is ' +
        'unless you include the records changed since.',
    );

    rerender(<ForgeRelationsToEmpty count={0} org="DEV" />);
    expect(container.textContent).toBe('');
  });
});

describe('ForgeRelationsEmptied', () => {
  it('counts what became of them, with the words of the org for those it refused', () => {
    render(
      <ForgeRelationsEmptied
        said={said({
          planned: 6,
          givenBack: 1,
          alreadyEmpty: 1,
          keptChanged: 1,
          refused: 1,
          notReached: 2,
          reasons: ['Roles is required'],
        })}
        org="DEV"
      />,
    );

    const result = screen.getByTestId('forge-removal-result-relations').textContent;
    expect(result).toContain(
      'AccountContactRelation: 1 emptied again · 1 empty already, or gone · ' +
        '1 kept, changed since the run · 1 refused · 2 not reached before the cancel',
    );
    expect(result).toContain('None is deleted.');
    expect(result).toContain('Roles is required');
  });

  it('says apart those this user does not see, and whether the recycle bin could be read', () => {
    const unseen = said({ planned: 2, givenBack: 1, notVisible: 1 });
    const { rerender } = render(<ForgeRelationsEmptied said={unseen} org="DEV" />);
    const result = () => screen.getByTestId('forge-removal-result-relations').textContent;
    expect(result()).toContain(
      '1 emptied again · 1 not visible to this user (neither found nor in the recycle bin)',
    );

    rerender(<ForgeRelationsEmptied said={{ ...unseen, binUnread: true }} org="DEV" />);
    expect(result()).toContain('(not found, and the recycle bin could not be read)');
  });

  it('says nothing of a removal that had none to empty', () => {
    const { container } = render(<ForgeRelationsEmptied said={undefined} org="DEV" />);
    expect(container.textContent).toBe('');
  });
});

describe('what a run’s mark says of them', () => {
  const t = i18n.t.bind(i18n) as Parameters<typeof relationsMarkPart>[0];

  it('says how many are left, or that they are emptied beside the records removed', () => {
    expect(relationsMarkPart(t, mark({ relationsLeft: 1 }))).toBe(
      '1 relation still holds what the run filled',
    );
    expect(relationsMarkPart(t, mark({ deleted: 3, relationsLeft: 0 }))).toBe(
      'relations it had filled emptied again',
    );
    expect(relationsMarkPart(t, mark({ deleted: 3 }))).toBeUndefined();
  });

  it('tells the mark of a run that had relations alone to take back, whose date line says it', () => {
    expect(markOfRelationsAlone(mark({ relationsLeft: 0 }))).toBe(true);
    expect(relationsMarkPart(t, mark({ relationsLeft: 0 }))).toBeUndefined();
    expect(markOfRelationsAlone(mark({ deleted: 1, relationsLeft: 0 }))).toBe(false);
    expect(markOfRelationsAlone(mark())).toBe(false);
  });
});
