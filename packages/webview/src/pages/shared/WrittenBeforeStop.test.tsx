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

  it('keeps what a load left to do, and drops an entry whose count or lookups read as none', () => {
    const left = {
      ...ACCOUNT,
      notSent: 3,
      lookupsLeft: [{ field: 'Main__c', records: 2 }],
      statusesLeft: 1,
    };
    expect(
      writtenAfterErrorOf([
        left,
        { ...ACCOUNT, notSent: 'three' },
        { ...ACCOUNT, statusesLeft: 'one' },
        { ...ACCOUNT, lookupsLeft: 'Main__c' },
        { ...ACCOUNT, lookupsLeft: [{ field: 'Main__c' }] },
      ]),
    ).toEqual([left]);
  });
});

describe('WrittenBeforeStop', () => {
  it('names the run, each object, and the counts something of was written', () => {
    render(
      <WrittenBeforeStop
        written={[ACCOUNT]}
        title="Before it ended:"
        run="load"
        testId="written"
      />,
    );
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
        run="load"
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

  it('names what a stopped run left to write and to set, and the way on of its run', () => {
    // It said what the run had written alone: the records left without their
    // lookup read as whole, and the objects never reached were nowhere.
    const left = [
      { ...ACCOUNT, failed: 0, lookupsLeft: [{ field: 'Main__c', records: 2 }] },
      { ...ACCOUNT, objectApiName: 'Case', inserted: 0, failed: 0, notSent: 12 },
    ];
    const { rerender } = render(
      <WrittenBeforeStop written={left} title="Before it ended:" run="load" testId="written" />,
    );

    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toContain(
      'Not sent',
    );
    expect(screen.getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      'Account',
      '2',
      '0',
      'Case',
      '0',
      '12',
    ]);
    expect(screen.getByTestId('written-lookups-left').textContent).toBe(
      'Lookups left to set: Account.Main__c (2).',
    );
    expect(screen.getByTestId('written-way-on').textContent).toBe(
      'A reload deletes what this load created, or finds it again, then writes the whole dataset.',
    );

    rerender(
      <WrittenBeforeStop written={left} title="Before it ended:" run="replay" testId="written" />,
    );
    expect(screen.getByTestId('written-way-on').textContent).toMatch(
      /run again with Replace ticked/,
    );
  });

  it('names the records left as drafts, and the way on of a run that left nothing else', () => {
    render(
      <WrittenBeforeStop
        written={[
          { ...ACCOUNT, objectApiName: 'Order', failed: 0, statusesLeft: 2 },
          { ...ACCOUNT, objectApiName: 'Contract', failed: 0, statusesLeft: 1200 },
        ]}
        title="Before it ended:"
        run="load"
        testId="written"
      />,
    );
    expect(screen.getByTestId('written-statuses-left').textContent).toBe(
      'Statuses left to set, the records created still drafts: Order (2), Contract (1,200).',
    );
    expect(screen.getByTestId('written-way-on').textContent).toMatch(/^A reload deletes/);
    expect(screen.queryByTestId('written-lookups-left')).toBeNull();
  });

  it('says no way on of a run that left nothing to do', () => {
    render(
      <WrittenBeforeStop
        written={[ACCOUNT]}
        title="Before it ended:"
        run="load"
        testId="written"
      />,
    );
    expect(screen.queryByTestId('written-way-on')).toBeNull();
    expect(screen.queryByText('Not sent')).toBeNull();
  });

  it('draws nothing of a run that had written nothing', () => {
    render(<WrittenBeforeStop written={[]} title="Before it ended:" run="load" testId="written" />);
    expect(screen.queryByTestId('written')).toBeNull();
  });
});
