import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ForgeReadRecords, ForgeRunRoots } from '@sandforge/shared';
import i18n from '../../i18n';
import { ForgeRootsResult } from './ForgeRootsResult';

const ROOTS: ForgeRunRoots = {
  objectApiName: 'Account',
  from: 'query',
  query: { where: "Industry = 'Energy'" },
  cap: 200,
  asked: 37,
  read: 37,
  gone: [],
  written: 37,
  linked: 0,
  failed: [],
  sha256: 'a'.repeat(64),
  readAt: 'not a date',
};

const READ: ForgeReadRecords[] = [
  { objectApiName: 'Account', read: 41, origin: { roots: 37, under: 0, named: 4 } },
  {
    objectApiName: 'Case',
    read: 120,
    origin: { roots: 0, under: 120, named: 0 },
    readUnder: ['Account', 'Contact'],
  },
  // Read by a run that kept no origin of it: nothing said of it here.
  { objectApiName: 'Task', read: 3 },
];

describe('ForgeRootsResult', () => {
  it('says the records the query chose, how many of them were written, and what reading what they reach sent the source', () => {
    render(
      <ForgeRootsResult
        roots={ROOTS}
        reads={{ source: 84 }}
        readByObject={READ}
        simulated={false}
        source="SRC"
      />,
    );

    expect(screen.getByTestId('forge-roots-result-chosen').textContent).toBe(
      i18n.t('forgeRun.rootsResult.fromQuery', {
        count: 37,
        formatted: '37',
        object: 'Account',
        cap: '200',
        at: 'not a date',
      }),
    );
    expect(screen.getByTestId('forge-roots-result-written').textContent).toBe(
      i18n.t('forgeRun.rootsResult.written', { written: '37', read: '37' }),
    );
    expect(screen.getByTestId('forge-roots-result-reads').textContent).toBe(
      i18n.t('forgeRun.rootsResult.reads', { count: 84, formatted: '84', source: 'SRC' }),
    );
    expect(screen.queryByTestId('forge-roots-result-failed')).toBeNull();
    expect(screen.queryByTestId('forge-roots-result-gone')).toBeNull();
  });

  it('says per object how its records came in, and the objects a parent read by id brought them under', () => {
    render(<ForgeRootsResult roots={ROOTS} readByObject={READ} simulated={false} source="SRC" />);

    const lines = [...screen.getByTestId('forge-roots-result-objects').querySelectorAll('li')].map(
      (li) => li.textContent,
    );
    expect(lines).toEqual([
      'Account: 41 read, 37 chosen by the query, 4 named by the clone’s records.',
      'Case: 120 read, 120 under the clone’s records. Read under Account, Contact: a parent read by id brings its other children, as the clone of one record does.',
    ]);
  });

  it('says nothing of an object no record of which was read, as the command line does', () => {
    const none = (objectApiName: string): ForgeReadRecords => ({
      objectApiName,
      read: 0,
      origin: { roots: 0, under: 0, named: 0 },
    });
    const { rerender } = render(
      <ForgeRootsResult
        roots={ROOTS}
        readByObject={[
          none('Entitlement'),
          ...READ,
          { ...none('Event'), readUnder: ['Account', 'Contact'] },
        ]}
        simulated={false}
        source="SRC"
      />,
    );

    const lines = [...screen.getByTestId('forge-roots-result-objects').querySelectorAll('li')].map(
      (li) => li.textContent ?? '',
    );
    expect(lines.map((line) => line.split(':')[0])).toEqual(['Account', 'Case']);
    // No line holds a part left empty.
    for (const line of lines) expect(line).not.toMatch(/,\s*[.)]/);

    rerender(
      <ForgeRootsResult
        roots={ROOTS}
        readByObject={[none('Event')]}
        simulated={false}
        source="SRC"
      />,
    );
    expect(screen.queryByTestId('forge-roots-result-objects')).toBeNull();
  });

  it('says the roots refused with their reason, the roots gone from the source apart, and those linked', () => {
    render(
      <ForgeRootsResult
        roots={{
          ...ROOTS,
          asked: 40,
          read: 38,
          written: 35,
          linked: 1,
          gone: ['001S00000000039AAA', '001S00000000040AAA'],
          failed: [{ id: '001S00000000038AAA', reason: 'REQUIRED_FIELD_MISSING' }],
        }}
        simulated={false}
        source="SRC"
      />,
    );

    expect(screen.getByTestId('forge-roots-result-written').className).toContain('status-warning');
    expect(screen.getByTestId('forge-roots-result-written').textContent).toContain(
      i18n.t('forgeRun.rootsResult.linked', { count: 1, formatted: '1' }),
    );
    expect(screen.getByTestId('forge-roots-result-gone').textContent).toBe(
      i18n.t('forgeRun.rootsResult.gone', { count: 2, formatted: '2', source: 'SRC' }),
    );
    expect(screen.getByTestId('forge-roots-result-failed').textContent).toContain(
      '001S00000000038AAA: REQUIRED_FIELD_MISSING',
    );
  });

  it('names the copies of an event and the rows of a series it did not clone, and what to start from', () => {
    render(
      <ForgeRootsResult
        roots={{
          ...ROOTS,
          objectApiName: 'Event',
          written: 34,
          notCloned: [
            { id: '00US00000000001AAA', why: 'copy' },
            { id: '00US00000000002AAA', why: 'copy' },
            { id: '00US00000000003AAA', why: 'series' },
          ],
        }}
        simulated
        source="SRC"
      />,
    );

    const copies = screen.getByTestId('forge-roots-result-copies');
    expect(copies.querySelector('p')?.textContent).toBe(
      i18n.t('forgeRun.rootsResult.copies', { count: 2, formatted: '2' }),
    );
    expect(copies.textContent).toContain('IsChild = false');
    expect([...copies.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      '00US00000000001AAA',
      '00US00000000002AAA',
    ]);
    const series = screen.getByTestId('forge-roots-result-series');
    expect(series.textContent).toContain('RecurrenceActivityId');
    expect(series.textContent).toContain('00US00000000003AAA');
    // The target refused none, and the run set none aside.
    expect(screen.queryByTestId('forge-roots-result-failed')).toBeNull();
    expect(screen.queryByTestId('forge-roots-result-not-written')).toBeNull();
  });

  it('names the records Salesforce writes itself that it did not clone, and what to start from', () => {
    const notCloned = [{ id: '0D5S00000000001AAA', why: 'platform' as const }];
    render(
      <ForgeRootsResult
        roots={{ ...ROOTS, objectApiName: 'FeedItem', notCloned }}
        simulated
        source="SRC"
      />,
    );

    const theirs = screen.getByTestId('forge-roots-result-by-the-platform');
    expect(theirs.querySelector('p')?.textContent).toBe(
      i18n.t('forgeRun.rootsResult.byThePlatform', { count: 1, formatted: '1' }),
    );
    expect(theirs.textContent).toContain('0D5S00000000001AAA');
    expect(screen.queryByTestId('forge-roots-result-copies')).toBeNull();
    expect(screen.queryByTestId('forge-roots-result-series')).toBeNull();
  });

  it('says of a clone taken up the roots its earlier part wrote, written like the others and never refused', () => {
    render(
      <ForgeRootsResult roots={{ ...ROOTS, writtenEarlier: 30 }} simulated={false} source="SRC" />,
    );

    expect(screen.getByTestId('forge-roots-result-written').textContent).toBe(
      '37 of 37 written. 30 of them by an earlier part of this clone, which this one took up.',
    );
    expect(screen.queryByTestId('forge-roots-result-failed')).toBeNull();
    expect(screen.queryByTestId('forge-roots-result-not-written')).toBeNull();
  });

  it('says the roots a run stopped before apart from those the target refused', () => {
    const failed: ForgeRunRoots['failed'] = [
      { id: '001S00000000036AAA', reason: 'not written', unanswered: true },
      { id: '001S00000000037AAA', reason: 'not written', unanswered: true },
    ];
    const { rerender } = render(
      <ForgeRootsResult roots={{ ...ROOTS, written: 35, failed }} simulated={false} source="SRC" />,
    );

    expect(screen.queryByTestId('forge-roots-result-failed')).toBeNull();
    const left = screen.getByTestId('forge-roots-result-not-written');
    expect(left.querySelector('p')?.textContent).toBe(
      i18n.t('forgeRun.rootsResult.notWritten', { count: 2, formatted: '2' }),
    );
    expect([...left.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      '001S00000000036AAA',
      '001S00000000037AAA',
    ]);
    expect(screen.getByTestId('forge-roots-result-written').className).toContain('status-warning');

    rerender(
      <ForgeRootsResult
        roots={{
          ...ROOTS,
          written: 34,
          failed: [...failed, { id: '001S00000000038AAA', reason: 'REQUIRED_FIELD_MISSING' }],
        }}
        simulated={false}
        source="SRC"
      />,
    );
    expect(
      [...screen.getByTestId('forge-roots-result-failed').querySelectorAll('li')].map(
        (li) => li.textContent,
      ),
    ).toEqual(['001S00000000038AAA: REQUIRED_FIELD_MISSING']);
  });

  it('says a simulation would write them, and that it wrote nothing', () => {
    render(<ForgeRootsResult roots={ROOTS} simulated source="SRC" />);

    expect(screen.getByTestId('forge-roots-result-written').textContent).toBe(
      i18n.t('forgeRun.rootsResult.wouldWrite', { written: '37', read: '37' }),
    );
  });

  it('says the run wrote the roots its simulation chose, and read the query again when they were a day old', () => {
    const { rerender } = render(
      <ForgeRootsResult roots={{ ...ROOTS, from: 'plan' }} simulated={false} source="SRC" />,
    );
    expect(screen.getByTestId('forge-roots-result-chosen').textContent).toContain(
      'its simulation chose',
    );

    rerender(
      <ForgeRootsResult
        roots={{ ...ROOTS, read: 39, readAgain: { roots: 37, readAt: 'then' } }}
        simulated={false}
        source="SRC"
      />,
    );
    expect(screen.getByTestId('forge-roots-result-read-again').textContent).toBe(
      i18n.t('forgeRun.rootsResult.readAgain', {
        count: 37,
        formatted: '37',
        read: '39',
        at: 'then',
      }),
    );
  });

  it('says the roots are those the run retried wrote under, when a retry took them up', () => {
    render(
      <ForgeRootsResult
        roots={{ ...ROOTS, from: 'plan', ofTheRunRetried: true }}
        simulated={false}
        source="SRC"
      />,
    );

    expect(screen.getByTestId('forge-roots-result-chosen').textContent).toBe(
      i18n.t('forgeRun.rootsResult.fromRetried', {
        count: 37,
        formatted: '37',
        object: 'Account',
        cap: '200',
        at: 'not a date',
      }),
    );
  });

  it('offers the roots with their copies as a file only when it is handed the export', () => {
    const { rerender } = render(<ForgeRootsResult roots={ROOTS} simulated={false} source="SRC" />);
    expect(screen.queryByTestId('forge-roots-result-export')).toBeNull();

    const onExport = vi.fn();
    rerender(<ForgeRootsResult roots={ROOTS} simulated={false} source="SRC" onExport={onExport} />);
    fireEvent.click(screen.getByTestId('forge-roots-result-export'));

    expect(onExport).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('forge-roots-result-export').textContent).toBe(
      i18n.t('forgeRun.rootsResult.export'),
    );
  });
});
