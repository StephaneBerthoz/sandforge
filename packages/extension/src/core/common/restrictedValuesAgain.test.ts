import { describe, expect, it, vi } from 'vitest';
import { sendWithoutRefusedValues, type SaveAnswer } from './restrictedValuesAgain.js';

type Row = Record<string, unknown>;

const TAKEN: SaveAnswer = { success: true };

const refusedOn = (
  field: string,
  statusCode = 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
): SaveAnswer => ({
  success: false,
  errorDetails: [{ statusCode, message: `${field}: bad value`, fields: [field] }],
});

/** Takes the fields named out of a row, as every caller does. */
const leaveOut = (row: Row, named: ReadonlyArray<{ field: string }>): boolean => {
  for (const { field } of named) delete row[field];
  return true;
};

describe('sendWithoutRefusedValues', () => {
  it('sends a record again without each value its lists refuse, one field a refusal, in its place', async () => {
    const rows: Row[] = [{ Name: 'Kept' }, { Name: 'Again', Rating: 'x', Industry: 'y' }];
    const send = vi.fn(async (again: Row[], _at: readonly number[]) =>
      again.map((row) => ('Industry' in row ? refusedOn('Industry') : TAKEN)),
    );

    const answers = await sendWithoutRefusedValues(
      rows,
      [TAKEN, refusedOn('Rating')],
      leaveOut,
      send,
    );

    expect(answers).toEqual([TAKEN, TAKEN]);
    expect(rows[1]).toEqual({ Name: 'Again' });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map(([, at]) => at)).toEqual([[1], [1]]);
  });

  it.each([
    ['refused on something else', refusedOn('Rating', 'FIELD_CUSTOM_VALIDATION_EXCEPTION')],
    ['refused on a field it was not sent with', refusedOn('Industry')],
    ['refused without a field named', { success: false, errorDetails: [] }],
  ])('leaves a record %s as it is', async (_case, answer) => {
    const send = vi.fn();

    expect(await sendWithoutRefusedValues([{ Rating: 'x' }], [answer], leaveOut, send)).toEqual([
      answer,
    ]);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the refusal of a record that goes nowhere without the field', async () => {
    const answer = refusedOn('Rating');
    const send = vi.fn();

    expect(await sendWithoutRefusedValues([{ Rating: 'x' }], [answer], () => false, send)).toEqual([
      answer,
    ]);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the last answer of a record a stop kept from going again', async () => {
    const answers = [refusedOn('Rating'), refusedOn('Rating')];

    const last = await sendWithoutRefusedValues(
      [{ Rating: 'x' }, { Rating: 'y' }],
      answers,
      leaveOut,
      async () => [TAKEN],
    );

    expect(last).toEqual([TAKEN, answers[1]]);
  });

  it('gives up on a target that refuses without end', async () => {
    const row: Row = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`F${i}`, 'x']));
    const send = vi.fn(async (again: Row[], _at: readonly number[]) =>
      again.map((one) => refusedOn(Object.keys(one)[0] ?? '')),
    );

    const [last] = await sendWithoutRefusedValues([row], [refusedOn('F0')], leaveOut, send);

    expect(last?.success).toBe(false);
    expect(send).toHaveBeenCalledTimes(10);
  });
});
