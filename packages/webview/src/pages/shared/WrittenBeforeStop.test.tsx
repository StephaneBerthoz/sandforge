import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { WrittenBeforeStop, writtenAfterErrorOf } from './WrittenBeforeStop';

const ACCOUNT = {
  objectApiName: 'Account',
  inserted: 2,
  placeholders: 0,
  failed: 1,
  deleted: 0,
  deactivated: 0,
};

describe('writtenAfterErrorOf', () => {
  it('keeps each object whose every count is a number, and nothing of an error without them', () => {
    expect(writtenAfterErrorOf(undefined)).toEqual([]);
    expect(writtenAfterErrorOf('two')).toEqual([]);
    expect(
      writtenAfterErrorOf([
        ACCOUNT,
        null,
        { ...ACCOUNT, objectApiName: 7 },
        { objectApiName: 'Case', inserted: 2 },
      ]),
    ).toEqual([ACCOUNT]);
  });
});

describe('WrittenBeforeStop', () => {
  it('names the run, each object, and the counts something of was written', () => {
    render(<WrittenBeforeStop written={[ACCOUNT]} title="Before it ended:" testId="written" />);
    expect(screen.getByTestId('written').textContent).toContain('Before it ended:');
    expect(screen.getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      'Account',
      '2',
      '1',
    ]);
  });

  it('counts beside what was written the records the stop kept from the target, objects it never reached among them', () => {
    const never = { ...ACCOUNT, objectApiName: 'Case', inserted: 0, failed: 0, notSent: 5 };
    render(
      <WrittenBeforeStop
        written={writtenAfterErrorOf([ACCOUNT, never])}
        title="Before it ended:"
        testId="written"
      />,
    );
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toContain(
      'Not sent',
    );
    expect(screen.getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      ...['Account', '2', '1', '0'],
      ...['Case', '0', '0', '5'],
    ]);
  });

  it('draws nothing of a run that had written nothing', () => {
    render(<WrittenBeforeStop written={[]} title="Before it ended:" testId="written" />);
    expect(screen.queryByTestId('written')).toBeNull();
  });
});
