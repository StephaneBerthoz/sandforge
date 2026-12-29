import { describe, expect, it } from 'vitest';
import type { EnvStepObject } from '@sandforge/shared';
import { readForgePreview, readForgeRemoval } from './forge.js';
import {
  relationsPreviewNotes,
  relationsWritten,
  withRelationsGivenBack,
} from './forgeRelations.js';

const RELATIONS = {
  planned: 4,
  givenBack: 2,
  alreadyEmpty: 1,
  keptChanged: 1,
  refused: 0,
  reasons: [],
};
const CONTACT: EnvStepObject = { object: 'Contact', created: 0, refused: 0, deleted: 2, kept: 0 };

/** What `sandforge-clone --remove --json` answers, read as an environment reads it. */
const removal = (relations?: Record<string, unknown>) =>
  readForgeRemoval(
    JSON.stringify({
      tool: 'sandforge-clone',
      version: 1,
      action: 'remove',
      summary: 's.json',
      target: 'TGT',
      includeChanged: false,
      result: { status: 'partial', planned: 0, objects: [], ...(relations ? { relations } : {}) },
      elapsedMs: 1,
    }),
  );

/** What its preview answers, read the same way. */
const preview = (relations?: Record<string, unknown>) =>
  readForgePreview(
    JSON.stringify({
      tool: 'sandforge-clone',
      version: 1,
      action: 'remove-preview',
      summary: 's.json',
      target: 'TGT',
      includeChanged: false,
      preview: { planned: 0, objects: [], userNames: {}, ...(relations ? { relations } : {}) },
      refusals: [],
      notes: [],
      elapsedMs: 1,
    }),
  );

describe('the relations of contacts the org held, as an environment reads them', () => {
  it('counts as kept those its user does not see', () => {
    const answer = removal({ ...RELATIONS, keptChanged: 0, notVisible: 1, binUnread: true });
    expect(withRelationsGivenBack([CONTACT], answer)[1]).toMatchObject({
      kept: 1,
      reason: expect.stringContaining('1 not visible to this user (not found, and the recycle'),
    });
  });

  it('says why a removal that kept one ended partial, beside the records it deleted', () => {
    expect(withRelationsGivenBack([CONTACT], removal(RELATIONS))).toEqual([
      CONTACT,
      {
        object: 'AccountContactRelation',
        created: 0,
        deleted: 0,
        refused: 0,
        kept: 1,
        reason:
          '2 given back empty, 1 empty already or gone, 1 kept, changed since the run, of 4 ' +
          'relation(s) of contacts the target held whose empty fields the run had filled',
      },
    ]);
    expect(relationsWritten(removal(RELATIONS))).toBe(2);
  });

  it('counts them with the relations the removal deleted, and what the org refused', () => {
    const own = {
      object: 'AccountContactRelation',
      created: 0,
      refused: 1,
      deleted: 3,
      kept: 1,
      reason: '1 refused',
    };
    const [step, ...others] = withRelationsGivenBack(
      [own],
      removal({ ...RELATIONS, refused: 2, reasons: ['INSUFFICIENT_ACCESS: no'] }),
    );

    expect(others).toEqual([]);
    expect(step).toMatchObject({ deleted: 3, refused: 3, kept: 4 });
    expect(step?.reason).toMatch(/^1 refused; 2 given back empty.+; INSUFFICIENT_ACCESS: no$/);
  });

  it('says in the plan of a destroy that they are emptied, not deleted', () => {
    expect(
      relationsPreviewNotes([
        preview(),
        preview({ ...RELATIONS, alreadyEmpty: 2, keptChanged: 0 }),
      ]),
    ).toEqual([
      'AccountContactRelation: 2 to give back empty, 2 empty already or gone, of 4 relation(s) of ' +
        'contacts the target held whose empty fields the run had filled, which are not deleted',
    ]);
  });

  it('leaves the answer of a removal that had none, or says none that reads, as it is', () => {
    expect(withRelationsGivenBack([CONTACT], removal())).toEqual([CONTACT]);
    expect(withRelationsGivenBack([CONTACT], removal({ planned: 'four' }))).toEqual([CONTACT]);
    expect(withRelationsGivenBack([CONTACT], undefined)).toEqual([CONTACT]);
    expect(relationsWritten(removal())).toBe(0);
    expect(relationsPreviewNotes([preview()])).toEqual([]);
  });
});
