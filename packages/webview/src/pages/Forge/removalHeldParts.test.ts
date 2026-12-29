import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { removalHeldParts } from './removalHeldParts';

describe('removalHeldParts', () => {
  const said = (object: Parameters<typeof removalHeldParts>[1]): string[] =>
    removalHeldParts(i18n.t, object);

  it('names what holds the records kept, and counts apart those that could not be read', () => {
    expect(said({ keptDependents: 3, heldBy: ['Task', 'Case'], heldUnread: 2 })).toEqual([
      '1 kept, records of Task, Case that stay depend on it',
      '2 kept: what depends on them could not be read',
    ]);
    expect(said({ keptDependents: 1, heldBy: [] })).toEqual([
      '1 kept: what depends on it could not be read',
    ]);
  });

  it('says no more than that they were kept of those neither holds, whose reasons say why', () => {
    expect(said({ keptDependents: 2, heldBy: [], heldUnread: 0 })).toEqual(['2 kept']);
  });

  it('says nothing where none was kept', () => {
    expect(said({ keptDependents: 0, heldBy: [] })).toEqual([]);
    expect(said({})).toEqual([]);
  });
});
