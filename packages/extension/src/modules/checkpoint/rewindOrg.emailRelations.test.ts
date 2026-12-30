import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  COLLEAGUE,
  SINCE,
  T0,
  clock,
  contact,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  taken,
  undone,
} from '../../test/rewindTestOrg.js';
import {
  EMAIL,
  EMAIL_OBJECTS,
  RELATION,
  EmailOrg,
  anEmail,
  email,
  relation,
} from '../../test/rewindEmailOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Deletes a relation, which Undo may not bring back alone. */
const NO_UNDO = { request: { acceptNoUndo: true } };

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

describe('the relations of an email, which say neither when they were last changed nor by whom', () => {
  it('are read, given back and deleted as any other record, and so by the undo', async () => {
    const t = await taken(anEmail, new EmailOrg(), EMAIL_OBJECTS);
    clock.now = SINCE;
    t.org.edit(RELATION, relation(2), { RelationId: contact(1) }, COLLEAGUE);
    t.org.add(RELATION, {
      Id: relation(9),
      EmailMessageId: email(1),
      RelationType: 'CcAddress',
      RelationAddress: 'late@example.com',
      RelationId: null,
      CreatedById: COLLEAGUE,
      LastModifiedById: COLLEAGUE,
    });
    const diff = await previewed(t);

    const result = resultOf(await rewound(t, diff.previewId, NO_UNDO));

    expect(result.unread ?? []).toEqual([]);
    expect(result.status).toBe('success');
    const now = (): unknown[] => t.org.all(RELATION).map((row) => [row.Id, row.RelationId]);
    expect(now().sort()).toEqual([
      [relation(1), contact(1)],
      [relation(2), contact(2)],
      [relation(3), null],
    ]);

    const undo = await undone(t, result.rewindId);

    expect(undo.notes ?? []).toEqual([]);
    expect(undo.residual).toEqual([]);
    expect(now()).toContainEqual([relation(2), contact(1)]);
  });

  it('come back alone where the recycle bin gives them, and nothing is said unread', async () => {
    const org = new EmailOrg();
    org.comesBackOnlyWithParent.delete(RELATION);
    const t = await taken(anEmail, org, EMAIL_OBJECTS);
    clock.now = SINCE;
    t.org.trash(RELATION, relation(2), COLLEAGUE);
    const diff = await previewed(t);

    const outcome = await rewound(t, diff.previewId, NO_UNDO);

    expect(resultOf(outcome).status).toBe('success');
    expect(JSON.stringify(outcome)).not.toContain('could not be read');
    expect(t.org.all(RELATION)).toHaveLength(3);
  });
});

describe('the sender of an email, which Salesforce copies into a field of its own', () => {
  it('is given back in FromAddress alone: sent beside it, the copy was refused and the rewind failed', async () => {
    const sender = (address: string) => ({ FromAddress: address, ValidatedFromAddress: address });
    const t = await taken(
      (org) => {
        anEmail(org);
        org.edit(EMAIL, email(1), sender('desk@example.com'), COLLEAGUE);
      },
      new EmailOrg(),
      EMAIL_OBJECTS,
    );
    clock.now = SINCE;
    t.org.edit(EMAIL, email(1), sender('late@example.com'), COLLEAGUE);
    t.org.refuseValue.set('ValidatedFromAddress', {
      value: 'desk@example.com',
      statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
      message: 'bad value for restricted picklist field: desk@example.com',
    });

    const result = resultOf(await rewound(t, (await previewed(t)).previewId));

    expect(result.status).toBe('success');
    const [held] = t.org.all(EMAIL);
    expect(held.FromAddress).toBe('desk@example.com');
    expect(t.org.updates.flatMap(({ records }) => records)).toEqual([
      { Id: email(1), FromAddress: 'desk@example.com' },
    ]);
  });
});
