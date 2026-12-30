import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type { SyncDeltaOutcome } from '@sandforge/shared';
import { SyncDeltaLine } from './SyncDeltaLine';

function outcome(overrides: Partial<SyncDeltaOutcome> = {}): SyncDeltaOutcome {
  return {
    read: 'delta',
    since: '2026-10-13T09:00:00.000Z',
    changed: 3,
    deletionsChecked: false,
    deleted: 0,
    deleteFailed: 0,
    ...overrides,
  };
}

function lineText(delta: SyncDeltaOutcome, simulated?: boolean): string {
  render(<SyncDeltaLine delta={delta} simulated={simulated} testId="line" />);
  return screen.getByTestId('line').textContent ?? '';
}

describe('SyncDeltaLine', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says a delta read since its watermark, what changed, what it deleted, and where the next run reads from', () => {
    const text = lineText(
      outcome({ deletionsChecked: true, deleted: 1, recorded: '2026-10-13T10:00:00.000Z' }),
    );
    expect(text).toMatch(/^Delta since 2026-10-13 \d\d:00:00 · 3 changed · 1 deleted/);
    expect(text).toMatch(/The next run reads the changes since 2026-10-13 \d\d:00:00\./);
  });

  it('says the point the read started from, not the watermark it is earlier than', () => {
    // Read five minutes before the last read, for saves that landed during
    // it: "since 09:00:00" counted a record saved at 08:58.
    const text = lineText(outcome({ readFrom: '2026-10-13T08:57:30Z' }));
    expect(text).toMatch(/^Delta since 2026-10-13 \d\d:57:30 · 3 changed/);
  });

  // "The next run reads the changes since": no run of it does.
  it('names no point the next run reads from for an object every run reads whole', () => {
    const first = lineText(
      outcome({
        read: 'full',
        reason: 'first_run',
        otherReasons: ['related_only'],
        recorded: '2026-10-13T10:00:00.000Z',
      }),
    );
    expect(first).toContain(
      'Full read (first run) · also: only its related records are read, looked for again at ' +
        'each run',
    );
    expect(first).not.toContain('The next run reads');
  });

  it('leaves deletions unsaid when the configuration does not carry them', () => {
    expect(lineText(outcome())).not.toContain('deleted');
  });

  it('says so when deletions the configuration carries were not looked for', () => {
    expect(
      lineText(outcome({ read: 'full', reason: 'first_run', deletionsNotLooked: 'noPoint' })),
    ).toContain('Deletions were not looked for: no earlier run of this object says since when.');
    cleanup();
    expect(lineText(outcome({ deletionsNotLooked: 'notReached' }))).toContain(
      'The run ended before it looked for the records the source deleted: the next run looks for them.',
    );
    cleanup();
    // A simulation carries none: only what the run itself would not look for is said.
    expect(lineText(outcome({ deletionsNotLooked: 'notReached' }), true)).not.toContain(
      'the source deleted',
    );
  });

  it('says what of the filter the read does not follow, and the way to read those records', () => {
    lineText(outcome({ filterNotFollowed: ['Account.Type', 'TODAY'] }));
    const said = screen.getByTestId('line-filter').textContent;
    expect(said).toContain(
      'The filter reads Account.Type, TODAY, which can change without the record being edited',
    );
    expect(said).toContain('Run full next time');
  });

  it('says the fields that came since the last full read, with the records whose values stay behind', () => {
    lineText(outcome({ fieldsSince: { fields: ['Region__c', 'Tier__c'], records: 12 } }));
    const said = screen.getByTestId('line-fields').textContent;
    expect(said).toContain('This run writes Region__c, Tier__c');
    expect(said).toContain('12 records the source has not changed since hold a value there');
    expect(said).toContain('Run full next time');
    cleanup();

    lineText(outcome({ fieldsSince: { fields: ['Notes__c'] } }));
    expect(screen.getByTestId('line-fields').textContent).toContain('may hold a value there');
  });

  it('says a full read with its reason', () => {
    expect(lineText(outcome({ read: 'full', since: undefined, reason: 'scope_changed' }))).toMatch(
      /^Full read \(filter, fields, key, mapping or files changed\) · 3 changed/,
    );
  });

  it('says a full read once the target sandbox was refreshed', () => {
    expect(lineText(outcome({ read: 'full', reason: 'target_refreshed' }))).toMatch(
      /^Full read \(the target sandbox was refreshed\) · 3 changed/,
    );
  });

  it('says a full read of an object whose target table was emptied since the last run', () => {
    expect(lineText(outcome({ read: 'full', reason: 'target_emptied' }))).toMatch(
      /^Full read \(the target holds no record of this object\) · 3 changed/,
    );
    cleanup();
    expect(
      lineText(outcome({ read: 'full', reason: 'no_modstamp', otherReasons: ['target_emptied'] })),
    ).toContain('also: the target holds no record of this object');
  });

  it.each<[Partial<SyncDeltaOutcome>, RegExp]>([
    [{ reason: 'source_refreshed' }, /^Full read \(the source sandbox was refreshed\) · 3 changed/],
    [
      { reason: 'target_refreshed', otherReasons: ['source_refreshed'] },
      /also: the source sandbox was refreshed · 3 changed/,
    ],
  ])('says a full read once the source sandbox was refreshed: %j', (why, said) => {
    expect(lineText(outcome({ read: 'full', ...why }))).toMatch(said);
  });

  it('says every other reason that holds beside the first', () => {
    expect(
      lineText(
        outcome({
          read: 'full',
          reason: 'target_refreshed',
          otherReasons: ['scope_changed', 'anonymization_rule_changed'],
        }),
      ),
    ).toMatch(
      /^Full read \(the target sandbox was refreshed\) · also: filter, fields, key, mapping or files changed · also: anonymization rules updated by SandForge · 3 changed/,
    );
  });

  it('says a full read once the anonymization was turned on or off, or keyed by another salt', () => {
    expect(lineText(outcome({ read: 'full', reason: 'anonymization_changed' }))).toMatch(
      /^Full read \(anonymization turned on or off, or another salt\)/,
    );
  });

  it('says a full read once an update changed the rules of the anonymization, and nothing of a salt', () => {
    // Neither turned on or off nor keyed by another salt: the first run after
    // an update read every object whole and said it was.
    const text = lineText(outcome({ read: 'full', reason: 'anonymization_rule_changed' }));
    expect(text).toMatch(/^Full read \(anonymization rules updated by SandForge\) · 3 changed/);
    expect(text).not.toContain('turned on or off');
    // A salt drawn for each run is kept by none: "same salt" was said of it too.
    expect(text).not.toContain('salt');
  });

  it('says the watermark was kept when the object did not finish', () => {
    expect(lineText(outcome())).toContain('Watermark kept');
  });

  it('says why the watermark was kept when the run left records without a lookup it was to set', () => {
    // Moved past them, the next run never read them again, and their lookup
    // stayed unset for good: the line said only "kept".
    const text = lineText(outcome({ lookupsOwed: 2 }));
    expect(text).toContain('Watermark kept');
    expect(screen.getByTestId('line-owed').textContent).toBe(
      '2 records are still without a lookup this run was to set: the watermark does not move ' +
        'past them, so the next run reads them again.',
    );
  });

  it('says nothing of lookups owed in a simulation, nor when none are', () => {
    lineText(outcome({ lookupsOwed: 1 }), true);
    expect(screen.queryByTestId('line-owed')).toBeNull();
  });

  it('says the texts earlier runs left out and what writes them, in a simulation too', () => {
    const textsOwed = { since: '2026-06-02T09:00:00.000Z', names: ['Contact', 'Lead'] };
    for (const simulated of [false, true]) {
      const { unmount } = render(
        <SyncDeltaLine delta={outcome({ textsOwed })} simulated={simulated} testId="line" />,
      );
      const said = screen.getByTestId('line-texts').textContent ?? '';
      expect(said).toContain('the names of Contact, Lead could not be read');
      expect(said).toContain('then use Run full next time, on the Saved tab');
      unmount();
    }
    lineText(outcome({}));
    expect(screen.queryByTestId('line-texts')).toBeNull();
  });

  it('says nothing of a watermark where none is ever kept', () => {
    const text = lineText(outcome({ read: 'full', since: undefined, reason: 'not_saved' }));
    expect(text).toContain('not a saved configuration');
    expect(text).not.toContain('Watermark');
    expect(text).not.toContain('next run');
  });

  it('says the deletions a simulation would carry, and no watermark', () => {
    const text = lineText(outcome({ deletionsChecked: true, deleted: 2 }), true);
    expect(text).toContain('2 would be deleted');
    expect(text).not.toContain('Watermark');
  });

  it('says deletions the target refused, and deletions that could not be read', () => {
    const text = lineText(
      outcome({ deletionsChecked: true, deleteFailed: 2, deletionError: 'INVALID_QUERY_LOCATOR' }),
    );
    expect(text).toContain('2 deletions refused by the target');
    expect(text).toContain('deletions were not all carried');
  });

  it('reads in the interface language', async () => {
    // Bundles other than English are loaded on demand.
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    expect(lineText(outcome({ changed: 1, deletionsChecked: true, deleted: 2 }))).toMatch(
      /^Delta depuis le .* · 1 modifié · 2 supprimés/,
    );
  });
});
