import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import ja from '../../i18n/locales/ja.json';
import { refusalsOf, SeedLeftToWrite, SeedStoppedByFile } from './SeedRunStop';

const WHY =
  "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
  'device, write): the call was not sent, nor any after it, and the run stopped there.';

describe('refusalsOf', () => {
  it('leaves out why the file stopped the run, which refused no record, and nothing else', () => {
    const refused = 'REQUIRED_FIELD_MISSING: Required fields are missing: [Name]';
    expect(refusalsOf({ errors: [refused, WHY] }, WHY)).toEqual([refused]);
    expect(refusalsOf({ errors: [refused, WHY] }, undefined)).toEqual([refused, WHY]);
  });
});

describe('SeedStoppedByFile', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says what gives the file its place back, what to do with the last records, and what the disk said', () => {
    render(<SeedStoppedByFile result={{ stoppedByFile: WHY }} testId="stop" />);

    const said = [...screen.getByTestId('stop').querySelectorAll('p')].map((p) => p.textContent);
    expect(said).toHaveLength(3);
    expect(said[0]).toContain('Free some disk space, or restore the right to write there.');
    expect(said[1]).toContain('delete its records there with “Sweep first” ticked');
    expect(said[2]).toBe(
      'The call of Contact was not sent, nor any after it: the file on this machine that keeps ' +
        'what the run writes took no more lines. The disk is full (ENOSPC).',
    );
  });

  it('says it in Japanese', async () => {
    i18n.addResourceBundle('ja', 'translation', ja, true, true);
    await i18n.changeLanguage('ja');
    render(<SeedStoppedByFile result={{ stoppedByFile: WHY }} testId="stop" />);

    const said = screen.getByTestId('stop').textContent;
    expect(said).toContain('ディスクの空き容量を増やすか');
    expect(said).toContain('Contact の呼び出しも');
    expect(said).not.toContain("The run's file");
  });

  it('says nothing of a seed its file did not stop', () => {
    render(<SeedStoppedByFile result={{}} testId="stop" />);

    expect(screen.queryByTestId('stop')).toBeNull();
  });
});

describe('SeedLeftToWrite', () => {
  const objects = [
    { objectApiName: 'Account', recordCount: 10 },
    { objectApiName: 'Contact', recordCount: 1600 },
    { objectApiName: 'Case', recordCount: 12 },
  ];
  const stopped = {
    cancelled: true,
    totalRecordsCreated: 110,
    objectResults: [
      {
        objectApiName: 'Account',
        recordsCreated: 10,
        recordsFailed: 0,
        createdIds: [],
        errors: [],
      },
      {
        objectApiName: 'Contact',
        recordsCreated: 100,
        recordsFailed: 0,
        createdIds: [],
        errors: [],
      },
    ],
  };

  it('says what a stopped seed still had to write, and that the same seed takes nothing up', () => {
    render(<SeedLeftToWrite objects={objects} result={stopped} testId="left" />);

    expect(screen.getByTestId('left').textContent).toBe(
      'Still to write: 1,500 Contact, 12 Case. The same seed, run again, takes nothing up: it ' +
        'writes every record anew. Delete the records of this one first.',
    );
  });

  it('says that the org may hold the records of a call no answer came for, and what finds them', () => {
    const mayHold =
      'A call it sent was never answered: the org may hold its records, which no count here ' +
      'includes. Tick “Sweep first” as you delete: the sweep looks for them and settles the call.';
    const { rerender } = render(
      <SeedLeftToWrite
        objects={[{ objectApiName: 'Contact', recordCount: 150 }]}
        result={{
          cancelled: true,
          mayHaveWritten: true,
          totalRecordsCreated: 0,
          objectResults: [
            {
              objectApiName: 'Contact',
              recordsCreated: 0,
              recordsFailed: 50,
              createdIds: [],
              errors: [],
            },
          ],
        }}
        testId="left"
      />,
    );
    expect(screen.getByTestId('left').textContent).toMatch(/^Still to write: 100 Contact\. /);
    expect(screen.getByTestId('left').textContent?.endsWith(mayHold)).toBe(true);

    rerender(
      <SeedLeftToWrite
        objects={[]}
        result={{ ...stopped, objectResults: [], mayHaveWritten: true }}
        testId="left"
      />,
    );
    expect(screen.getByTestId('left').textContent).toBe(mayHold);
  });

  it.each([
    ['went to its end', { ...stopped, cancelled: false }],
    ['had created nothing', { ...stopped, totalRecordsCreated: 0 }],
  ])('says nothing of a seed that %s', (_, result) => {
    render(<SeedLeftToWrite objects={objects} result={result} testId="left" />);

    expect(screen.queryByTestId('left')).toBeNull();
  });
});
