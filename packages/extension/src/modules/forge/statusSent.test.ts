import { describe, expect, it } from 'vitest';

import { memoryRunFile, ForgeRunStore, journalLines } from './ForgeRunStore.js';
import { runPartsSaid, machineSpanOf } from './runParts.js';
import { StatusesSentRead, statusSentLine, statusesLanded, unansweredByRecord } from './statusSent';

const id = (n: number): string => `801${String(n).padStart(12, '0')}AAA`;
const key = (n: number): string => id(n).slice(0, 15);
const USER = '005000000000001';
const COLLEAGUE = '005000000000077';
const SENT = '2026-10-13T10:00:04.000Z';

const line = (...of: number[]): string =>
  statusSentLine(
    'Order',
    of.map((n) => ({ id: id(n), status: 'Activated' })),
    new Date(SENT),
  );

/** The ids of the statuses left with no answer once `lines` are read. */
function unanswered(...lines: string[]): string[] | undefined {
  const read = new StatusesSentRead();
  for (const one of lines) read.take(one);
  return read.unanswered?.map((sent) => sent.id);
}

describe('the statuses a journal says were sent', () => {
  it('are those of the call a run was killed during', () => {
    expect(unanswered(line(1, 2))).toEqual([id(1), id(2)]);
    const read = new StatusesSentRead();
    read.take(line(1));
    expect(read.unanswered).toEqual([
      { objectApiName: 'Order', id: id(1), status: 'Activated', at: SENT },
    ]);
  });

  it('are none once given, refused, or followed by the end of the run', () => {
    const given = JSON.stringify(['g', 'Order', id(1)]);
    const ended = (status: string) => JSON.stringify({ end: { status, at: SENT } });

    expect(unanswered(line(1, 2), given)).toEqual([id(2)]);
    // The call after it went: the org had refused the second.
    expect(unanswered(line(1, 2), given, line(3))).toEqual([id(3)]);
    expect(unanswered(line(1), ended('success'))).toBeUndefined();
    // The end another window gave it says nothing of its last call.
    expect(unanswered(line(1), ended('interrupted'))).toEqual([id(1)]);
  });

  it('keep the one whose answer was lost, whatever the run did next', () => {
    const lost = JSON.stringify(['k', 'Order', id(1), 'unknown']);

    expect(unanswered(line(1, 2), lost, line(3), '{"end":{"status":"success"}}')).toEqual([id(1)]);
  });

  it('are read past a line cut as it was written, or that names no record', () => {
    expect(unanswered(line(1).slice(0, -6), '["r","Order",[["x","Activated"]],"never"]')).toBe(
      undefined,
    );
  });

  it('go with the span of the part that sent them, whose end they do not date', async () => {
    const file = memoryRunFile(
      `${JSON.stringify({ run: { journalId: 'j', targetOrgId: 'tgt', startedAt: SENT } })}\n`,
    );
    const store = ForgeRunStore.open(file);
    store.beginPart(new Date('2026-10-13T10:00:00.000Z'));
    store.sent('Order', [], [], new Date('2026-10-13T10:00:02.000Z'));
    store.sendingStatuses('Order', [{ id: id(1), status: 'Activated' }]);
    async function* lines(): AsyncGenerator<string> {
      for (const { text } of journalLines(file)) yield text;
    }

    const [part] = await runPartsSaid(lines());

    expect(part?.endedAt).toBe('2026-10-13T10:00:02.000Z');
    expect(part && machineSpanOf(part)?.statusesSent).toMatchObject([
      { objectApiName: 'Order', id: id(1), status: 'Activated' },
    ]);
  });
});

describe('a status the org gave once its run was killed', () => {
  const at = Date.parse(SENT);
  const landed = '2026-10-13T10:00:43.000Z';
  const row = (more: Record<string, unknown> = {}) => ({
    Id: id(1),
    Status: 'Activated',
    ActivatedDate: landed,
    ActivatedById: `${USER}AAA`,
    LastModifiedDate: landed,
    LastModifiedById: `${USER}AAA`,
    ...more,
  });
  const landedOf = (held: Record<string, unknown>, sentAt = at) =>
    statusesLanded(
      { query: async () => ({ totalSize: 1, records: [held] }) },
      'Order',
      [{ id: id(1), statusSent: [{ status: 'Activated', at: sentAt }] }],
      USER,
    );

  it('is the run’s: the one it sent, given by its user soon after, nothing changed since', async () => {
    expect([...(await landedOf(row()))]).toEqual([key(1)]);
  });

  it.each([
    ['another status', { Status: 'Closed' }],
    ['given by someone else', { ActivatedById: `${COLLEAGUE}AAA` }],
    ['changed since by someone else', { LastModifiedById: `${COLLEAGUE}AAA` }],
    ['changed since by the user it wrote as', { LastModifiedDate: '2026-10-13T10:00:50.000Z' }],
    ['of an object that does not date it', { ActivatedDate: null }],
    ['given before its call went', { ActivatedDate: '2026-10-13T09:58:00.000Z' }],
  ])('is not when it is %s', async (_what, more) => {
    expect(await landedOf(row(more))).toEqual(new Set());
  });

  it('is not when it was given later than its call could last, or cannot be read', async () => {
    expect(await landedOf(row(), at - 11 * 60_000)).toEqual(new Set());
    const refused = await statusesLanded(
      { query: () => Promise.reject(new Error('INVALID_FIELD')) },
      'Order',
      [{ id: id(1), statusSent: [{ status: 'Activated', at }] }],
      USER,
    );
    expect(refused).toEqual(new Set());
  });

  it('is read against when it went on the org’s clock', () => {
    const sent = [{ objectApiName: 'Order', id: id(1), status: 'Activated', at: SENT }];

    expect(
      unansweredByRecord([
        { sent, aheadMs: 5_000 },
        { sent: undefined, aheadMs: 0 },
      ]).get(key(1)),
    ).toEqual([{ status: 'Activated', at: at + 5_000 }]);
  });
});
