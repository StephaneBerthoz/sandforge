import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { SyncWrittenLines, hasWrittenLines, linkedOf } from './SyncWrittenLines';

describe('SyncWrittenLines', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says the records linked to one the target holds, with its words, and those written without a lookup, in no colour of a refusal', () => {
    render(
      <SyncWrittenLines
        result={{
          linkedToExisting: {
            records: 3,
            refusal: 'DUPLICATE_VALUE: duplicate value found: Code__c',
          },
          lookupsLeftOut: [
            { records: 1, fields: ['Key_Contact__c'], reason: 'notInTarget' },
            { records: 12, fields: ['OwnerId'], reason: 'ownerRefusedEarlier' },
          ],
        }}
        testId="lines"
      />,
    );

    expect(screen.getByTestId('lines-linked').textContent).toBe(
      '3 records linked to records the target org already holds, not written: the target ' +
        'refused them as duplicates of those records, and what the run writes under them ' +
        "points there. The target's words: DUPLICATE_VALUE: duplicate value found: Code__c",
    );
    expect(screen.getByTestId('lines-notInTarget').textContent).toBe(
      '1 record written without Key_Contact__c: it named a record the target org does not have.',
    );
    expect(screen.getByTestId('lines-ownerRefusedEarlier').textContent).toBe(
      '12 records written without OwnerId from the start: the target org refused the same ' +
        'owner earlier in this run, a user it does not have.',
    );
    // Listed among the refusals, they read "1 × LINKED_TO_EXISTING" in red.
    const list = screen.getByTestId('lines');
    expect(list.className).toContain('text-text-secondary');
    expect(list.className).not.toContain('status-error');
  });

  it('says the lookup left as it is, the target org not having said whose value it holds', () => {
    render(
      <SyncWrittenLines
        result={{ lookupsLeftOut: [{ records: 2, fields: ['ParentId'], reason: 'whoseNotKnown' }] }}
        testId="lines"
      />,
    );

    expect(screen.getByTestId('lines-whoseNotKnown').textContent).toBe(
      '2 records written without ParentId: it names another record, and the target org did not ' +
        'say if it did before the run. Left as it is: the next run sets it.',
    );
  });

  it('says the records linked to the copy of an earlier run by the date of that run, whose removal deletes it', () => {
    const copies = [{ records: 2, runAt: '2026-10-14T08:05:00' }];
    const refusal = 'DUPLICATE_VALUE: duplicate value found';
    const { rerender } = render(
      <SyncWrittenLines
        result={{ linkedToExisting: { records: 2, refusal, copies } }}
        testId="lines"
      />,
    );

    expect(screen.queryByTestId('lines-linked')).toBeNull();
    expect(screen.getByTestId('lines-linkedToCopy').textContent).toBe(
      '2 records linked to copies the run of 2026-10-14 08:05 made, not written: the target ' +
        'refused them as duplicates of those copies. What the run writes under them points ' +
        "there, and removing that earlier run deletes the copies. The target's words: " +
        refusal,
    );

    rerender(
      <SyncWrittenLines
        result={{ linkedToExisting: { records: 3, refusal, copies } }}
        testId="lines"
      />,
    );
    expect(screen.getByTestId('lines-linked').textContent).toMatch(/^1 record linked to a record/);
    expect(screen.getByTestId('lines-linkedToCopy').textContent).not.toContain(refusal);
  });

  it('says the records that held other values in the target, and what was decided of them', () => {
    const conflictsSettled = {
      records: 2,
      kept: 1,
      fields: ['Name', 'Phone'],
      strategy: 'target_wins' as const,
    };
    const { rerender } = render(<SyncWrittenLines result={{ conflictsSettled }} testId="lines" />);

    expect(hasWrittenLines({ conflictsSettled })).toBe(true);
    expect(screen.getByTestId('lines-conflicts').textContent).toBe(
      "2 records written held other values in the target: “Keep the target's values” decided " +
        'which stays. Left with a value of the target: 1. Fields that differ: Name, Phone.',
    );
    expect(screen.queryByTestId('lines-conflictsAnonymized')).toBeNull();

    // Read whole for a changed anonymization: what the target keeps may be in clear.
    const delta = {
      read: 'full' as const,
      reason: 'anonymization_changed' as const,
      changed: 2,
      deleted: 0,
      deleteFailed: 0,
      deletionsChecked: false,
    };
    rerender(<SyncWrittenLines result={{ conflictsSettled, delta }} testId="lines" />);
    expect(screen.getByTestId('lines-conflictsAnonymized').textContent).toContain(
      "To replace it, run the configuration in full with “Overwrite it with the source's values”.",
    );
    // A refresh of the target said first silenced it, though the values it brought stayed.
    rerender(
      <SyncWrittenLines
        result={{
          conflictsSettled,
          delta: {
            ...delta,
            reason: 'target_refreshed',
            otherReasons: ['anonymization_rule_changed'],
          },
        }}
        testId="lines"
      />,
    );
    expect(screen.getByTestId('lines-conflictsAnonymized').textContent).toContain(
      'a value the target keeps then stays as it was, personal data perhaps included',
    );
    rerender(
      <SyncWrittenLines
        result={{ conflictsSettled: { ...conflictsSettled, kept: 0 }, delta }}
        testId="lines"
      />,
    );
    expect(screen.queryByTestId('lines-conflictsAnonymized')).toBeNull();
  });

  it('says apart the records linked to one this run created, which removing the run deletes', () => {
    const result = {
      linkedToCreated: { records: 2, refusal: 'DUPLICATES_DETECTED: Use one of these records?' },
    };
    render(<SyncWrittenLines result={result} testId="lines" />);

    expect(hasWrittenLines(result)).toBe(true);
    expect(linkedOf({ ...result, linkedToExisting: { records: 1 } })).toBe(3);
    expect(screen.queryByTestId('lines-linked')).toBeNull();
    expect(screen.getByTestId('lines-linkedToCreated').textContent).toBe(
      '2 records linked to records this run created, not written: the target refused them as ' +
        'copies of those records. What the run writes under them points there, and removing the ' +
        "run deletes those records. The target's words: DUPLICATES_DETECTED: Use one of these records?",
    );
  });

  it('says the contact roles linked to the ones the platform wrote with their opportunity, and how many an update gave their fields', async () => {
    const result = {
      writtenByThePlatform: {
        records: 2,
        given: 1,
        refusal: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: A role needs a reason',
      },
    };
    const { unmount } = render(<SyncWrittenLines result={result} testId="lines" />);

    expect(hasWrittenLines(result)).toBe(true);
    expect(screen.getByTestId('lines-byThePlatform').textContent).toBe(
      '2 contact roles linked to the ones the platform wrote with their opportunity, for the ' +
        "contact each went in with, not written; given the source's fields they lacked: 1. " +
        "The target's words: FIELD_CUSTOM_VALIDATION_EXCEPTION: A role needs a reason",
    );
    unmount();
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(
      <SyncWrittenLines
        result={{ writtenByThePlatform: { records: 1, given: 1 } }}
        testId="lines"
      />,
    );
    expect(screen.getByTestId('lines-byThePlatform').textContent).toBe(
      fr.sync.written.byThePlatform_one.replace('{{count}}', '1').replace('{{given}}', '1'),
    );
  });

  it('says the tasks linked to the ones the platform wrote for their emails, and the field one went without', () => {
    const result = {
      objectApiName: 'Task',
      writtenByThePlatform: { records: 2, given: 2 },
      linkedWithout: [{ field: 'Status', records: 1, why: 'fixed' as const }],
    };
    render(<SyncWrittenLines result={result} testId="lines" />);

    expect(linkedOf(result)).toBe(2);
    expect(screen.getByTestId('lines-byThePlatform').textContent).toBe(
      '2 tasks linked to the ones the platform wrote for their emails, not written; given the ' +
        "source's fields: 2. Removing the run deletes them with the rest.",
    );
    expect(screen.getByTestId('lines-linkedWithout').textContent).toContain('Status');
  });

  it('says the relations linked to the ones the platform makes of a contact with its account, what they were given and what they keep', () => {
    const result = {
      directRelations: {
        records: 4,
        given: 1,
        refusal: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: A role needs a reason',
        kept: { records: 2, fields: ['IsActive', 'Roles'] },
      },
    };
    render(<SyncWrittenLines result={result} testId="lines" />);

    expect(hasWrittenLines(result)).toBe(true);
    expect(linkedOf({ ...result, linkedToExisting: { records: 1 } })).toBe(5);
    expect(screen.getByTestId('lines-directRelations').textContent).toBe(
      '4 relations linked to the ones the platform makes of a contact with its account, not ' +
        "written; given the source's fields they lacked: 1. The target's words: " +
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: A role needs a reason',
    );
    expect(screen.getByTestId('lines-directRelationsKept').textContent).toBe(
      '2 of them keep their own value of IsActive, Roles, which the source holds another of: ' +
        'the target org held the contact before the run, or someone has written to the relation since it was made.',
    );
  });

  it('names the fields the target refused on a relation given the others', () => {
    render(
      <SyncWrittenLines
        result={{
          directRelations: {
            records: 2,
            given: 2,
            without: { records: 1, fields: ['IsActive'], refusal: 'INVALID_FIELD: no' },
          },
        }}
        testId="lines"
      />,
    );

    expect(screen.getByTestId('lines-directRelationsWithout').textContent).toBe(
      '1 of them was given the other fields without IsActive, which the target refused. The ' +
        "target's words: INVALID_FIELD: no",
    );
  });

  it('says nothing of kept values when no relation keeps one', () => {
    render(
      <SyncWrittenLines result={{ directRelations: { records: 1, given: 1 } }} testId="lines" />,
    );

    expect(screen.getByTestId('lines-directRelations').textContent).toMatch(/^1 relation linked/);
    expect(screen.queryByTestId('lines-directRelationsKept')).toBeNull();
    expect(screen.queryByTestId('lines-directRelationsWithout')).toBeNull();
  });

  it('says the contacts the platform wrote with their person account, what their accounts were given and what they keep', () => {
    const result = {
      personContacts: {
        records: 70,
        given: 3,
        kept: 2,
        refusal: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: A level needs a date',
        without: { records: 1, fields: ['Mentor__pc'] },
      },
    };
    render(<SyncWrittenLines result={result} testId="lines" />);

    expect(hasWrittenLines(result)).toBe(true);
    expect(linkedOf({ ...result, linkedToExisting: { records: 1 } })).toBe(71);
    expect(screen.getByTestId('lines-personContacts').textContent).toBe(
      '70 contacts written by the platform with their person account, not sent: each linked to ' +
        'the one the target org holds with that account. Accounts given the fields of their ' +
        "contact they lacked: 3. The target's words: " +
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: A level needs a date',
    );
    expect(screen.getByTestId('lines-personContactsWithout').textContent).toBe(
      '1 of those accounts was given the other fields without Mentor__pc, which the target org ' +
        'did not take.',
    );
    expect(screen.getByTestId('lines-personContactsKept').textContent).toBe(
      '2 of those accounts were in the target org before the run, and keep their fields: an ' +
        'insert writes over no record.',
    );
  });

  it('says the accounts a stop left without the fields of their contact', () => {
    render(
      <SyncWrittenLines
        result={{ personContacts: { records: 70, given: 3, notReached: 12 } }}
        testId="lines"
      />,
    );

    expect(screen.getByTestId('lines-personContactsNotReached').textContent).toBe(
      'The run stopped before 12 of those accounts were given the fields of their contact: the ' +
        'next run gives them.',
    );
  });

  it('says of a delete the contacts of person accounts left to go with their account', () => {
    render(
      <SyncWrittenLines
        result={{ operation: 'delete', personContacts: { records: 1, given: 0 } }}
        testId="lines"
      />,
    );

    expect(screen.getByTestId('lines-personContacts').textContent).toBe(
      '1 contact of a person account left as it is: the platform deletes it with its account, ' +
        'and never by itself.',
    );
    expect(screen.queryByTestId('lines-personContactsKept')).toBeNull();
  });

  it('says the records sent again for a lock and what they came to, which only the log said', () => {
    const result = { sentAgainForALock: { rows: 150, written: 150, stillLocked: 0 } };
    render(<SyncWrittenLines result={result} testId="lines" />);

    expect(hasWrittenLines(result)).toBe(true);
    expect(screen.getByTestId('lines-sentAgainForALock').tagName).toBe('LI');
    expect(screen.getByTestId('lines-sentAgainForALock').textContent).toBe(
      '150 records the target org refused because it could not lock a record their write ' +
        'needed (UNABLE_TO_LOCK_ROW) went again on their own, up to 3 times, waiting longer ' +
        'each time: 150 written.',
    );
  });

  it('says nothing of a write that linked no record and left no lookup out', () => {
    render(<SyncWrittenLines result={{}} testId="lines" />);

    expect(screen.queryByTestId('lines')).toBeNull();
    expect(hasWrittenLines({})).toBe(false);
  });

  it('says the source would not answer for its user, and never that a permission lacks', () => {
    render(
      <SyncWrittenLines
        result={{ encryptedLeftOut: ['Tax_Id__c'], encryptedUnread: 'ECONNRESET' }}
        testId="lines"
      />,
    );

    const said = screen.getByTestId('lines-encrypted').textContent;
    expect(said).toContain('has View Encrypted Data could not be read (ECONNRESET)');
    expect(said).not.toContain('lacking');
  });

  it('says the encrypted fields every record went without, read masked from the source, in the panel language', async () => {
    const result = { encryptedLeftOut: ['Tax_Id__c'] };
    const { unmount } = render(<SyncWrittenLines result={result} testId="lines" />);

    expect(hasWrittenLines(result)).toBe(true);
    expect(screen.getByTestId('lines-encrypted').textContent).toBe(
      'Tax_Id__c: encrypted fields the user SandForge reads the source org as sees masked, ' +
        'lacking View Encrypted Data. Left out of every record written, rather than copied as masks.',
    );
    unmount();
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(<SyncWrittenLines result={result} testId="lines" />);
    expect(screen.getByTestId('lines-encrypted').textContent).toBe(
      fr.runResults.encryptedLeftOut.replace('{{fields}}', 'Tax_Id__c'),
    );
  });

  it('says the records written again without the fields the target refused, each with what refused it and its words', async () => {
    const result = {
      writtenWithoutFields: {
        rows: 2,
        fields: [
          {
            field: 'Phone',
            refusedBy: 'validation-rule' as const,
            reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33 X XX XX XX XX.',
            rows: 2,
          },
          {
            field: 'Email',
            refusedBy: 'invalid-email' as const,
            reason: 'INVALID_EMAIL_ADDRESS: invalid email address: <value>',
            rows: 1,
          },
        ],
      },
    };
    render(<SyncWrittenLines result={result} testId="lines" />);

    expect(hasWrittenLines(result)).toBe(true);
    await screen.findByTestId('lines-withoutFields-Phone');
    expect(screen.getByTestId('lines-withoutFields').firstChild?.textContent).toBe(
      '2 records written again without the fields the target org refused them on:',
    );
    expect(screen.getByTestId('lines-withoutFields-Phone').textContent).toBe(
      "Phone, left out of 2 records: a validation rule refused it. The target's words: " +
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33 X XX XX XX XX.',
    );
    expect(screen.getByTestId('lines-withoutFields-Email').textContent).toBe(
      'Email, left out of 1 record: the target org does not take its value as an email address. ' +
        "The target's words: INVALID_EMAIL_ADDRESS: invalid email address: <value>",
    );
  });

  it('says the order products that take the list price of the price they point to', () => {
    const result = { listPricesLeftOut: 1 };
    render(<SyncWrittenLines result={result} testId="lines" />);

    expect(hasWrittenLines(result)).toBe(true);
    expect(screen.getByTestId('lines-listPricesLeftOut').textContent).toContain(
      '1 order product goes in without the list price that was read',
    );
  });

  it('says the prices that go at the amount of the standard price of the target', () => {
    const result = { pricesAtStandard: 2 };
    render(<SyncWrittenLines result={result} testId="lines" />);

    expect(hasWrittenLines(result)).toBe(true);
    expect(screen.getByTestId('lines-listPricesLeftOut-standard').textContent).toContain(
      '2 prices that use the standard price go in at the amount the target org holds that one at',
    );
  });

  it('says the value written in place of one the list of a field the target requires does not hold', async () => {
    const refused = {
      refusedBy: 'restricted-picklist' as const,
      reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field',
    };
    render(
      <SyncWrittenLines
        result={{
          writtenWithoutFields: {
            rows: 3,
            fields: [
              { ...refused, field: 'Tier__c', rows: 1 },
              {
                ...refused,
                field: 'Kind__c',
                rows: 3,
                replacedWith: 'Low',
                firstOf: 'record-type',
              },
            ],
          },
        }}
        testId="lines"
      />,
    );

    // Drawn by a part of its own, fetched by the first line of the kind.
    expect((await screen.findByTestId('lines-withoutFields-Tier__c')).textContent).toMatch(
      /^Tier__c, left out of 1 record: /,
    );
    expect(screen.getByTestId('lines-withoutFields-Kind__c').textContent).toMatch(
      /^Kind__c, written with “Low”, the first value their record type takes, on 3 records: /,
    );
  });

  it('says the records updated that keep a value the target takes only at creation', () => {
    const result = { createOnlyKept: { records: 948, fields: ['Master__c'] } };
    render(<SyncWrittenLines result={result} testId="lines" />);

    expect(hasWrittenLines(result)).toBe(true);
    expect(screen.getByTestId('lines-createOnlyKept').textContent).toContain(
      "948 updated records keep the target org's own value of Master__c",
    );
  });

  it('says the lookups set once the object they name was written, and those a cycle left without, with why', () => {
    render(
      <SyncWrittenLines
        result={{
          lookupsSetAfter: { records: 3, fields: ['Primary_Contact__c'], after: ['Contact'] },
          lookupsLeftOut: [
            { records: 1, fields: ['Primary_Contact__c'], reason: 'parentRefused' },
            {
              records: 2,
              fields: ['ParentId'],
              reason: 'notSet',
              refusal: 'FIELD_INTEGRITY_EXCEPTION: parent loop',
            },
            { records: 1, fields: ['ParentId'], reason: 'notReached' },
          ],
        }}
        testId="lines"
      />,
    );

    expect(screen.getByTestId('lines-setAfter').textContent).toBe(
      '3 records given Primary_Contact__c once the Contact records were written: they name ' +
        'each other, so they went in first without it.',
    );
    expect(screen.getByTestId('lines-parentRefused').textContent).toBe(
      '1 record written without Primary_Contact__c: the record it names, written after it, ' +
        'was refused in this run.',
    );
    expect(screen.getByTestId('lines-notSet').textContent).toBe(
      '2 records written without ParentId: the target org refused setting it once the records ' +
        "they name were written. The target's words: FIELD_INTEGRITY_EXCEPTION: parent loop",
    );
    expect(screen.getByTestId('lines-notReached').textContent).toBe(
      '1 record written without ParentId: the run was stopped before setting it.',
    );
    expect(screen.getByTestId('lines').className).not.toContain('status-error');
  });

  it.each([
    ['sets', 'The same sync, run again, sets it.'],
    [
      'setsOnceSettled',
      'The same sync, run again, sets it once the call that was never answered is settled. ' +
        'Until then it is refused, and the refusal says what settles it.',
    ],
    [
      'copiesAgain',
      'Run again, the same sync would copy these records a second time: delete what this one ' +
        'created first, or set it by hand.',
    ],
  ] as const)(
    'says what the same run made again does of a lookup a stop left: %s',
    (runAgain, said) => {
      render(
        <SyncWrittenLines
          result={{
            lookupsLeftOut: [
              { records: 2, fields: ['ParentId'], reason: 'notReached', runAgain },
              { records: 1, fields: ['OwnerId'], reason: 'notInTarget' },
            ],
          }}
          testId="lines"
        />,
      );

      expect(screen.getByTestId('lines-notReached').textContent).toBe(
        `2 records written without ParentId: the run was stopped before setting it. ${said}`,
      );
      expect(screen.getByTestId('lines-notInTarget').textContent).not.toContain('again');
    },
  );

  it.each([
    ['sets', ' Run it again: there is nothing to change first.'],
    [
      'setsOnceSettled',
      ' Run it again once the call that was never answered is settled. Until then it is refused, ' +
        'and the refusal says what settles it.',
    ],
    [
      'copiesAgain',
      ' Run again, the same sync would copy a second time what this one created: delete that ' +
        'first, then run it again.',
    ],
    [undefined, ''],
  ] as const)(
    'says what the same run made again does of the records a stop left before their second try: %s',
    (runAgain, said) => {
      const refusal = 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id';
      render(
        <SyncWrittenLines
          result={{ notSentAgain: { records: 2, refusal, ...(runAgain ? { runAgain } : {}) } }}
          testId="lines"
        />,
      );
      expect(screen.getByTestId('lines-notSentAgain').textContent).toBe(
        '2 records not sent again: the target refused them as first sent, and the run was stopped ' +
          `before it sent them again without what was refused.${said} The target's words: ${refusal}`,
      );
    },
  );

  it('says the record type the target gave the records created without one, as read back, and names what still ran where it set another', () => {
    const result = {
      recordTypeGiven: {
        objectApiName: 'Opportunity',
        rows: 1,
        why: { masterInSource: 1 },
        predicted: {
          developerName: 'SFX_Retail',
          label: 'SFX Retail',
          basis: 'onlyOneOpen' as const,
        },
        readBack: {
          read: 1,
          types: [{ developerName: 'SFX_Retail', label: 'SFX Retail', rows: 1 }],
        },
      },
    };
    const { unmount } = render(<SyncWrittenLines result={result} testId="lines" />);

    expect(hasWrittenLines(result)).toBe(true);
    expect(screen.getByTestId('lines-recordType').textContent).toBe(
      '1 Opportunity record created without a record type, on Master in the source: it went ' +
        'in as SFX_Retail (SFX Retail), as read back.',
    );
    unmount();

    render(
      <SyncWrittenLines
        result={{
          recordTypeGiven: {
            ...result.recordTypeGiven,
            readBack: {
              read: 1,
              types: [{ developerName: 'SFX_Other', label: 'SFX Other', rows: 1 }],
            },
          },
        }}
        stillRan={[
          { objectApiName: 'Opportunity', kind: 'flow', name: 'Set Type', why: 'noBypass' },
        ]}
        testId="lines"
      />,
    );
    const differs = screen.getByTestId('lines-recordType');
    expect(differs.textContent).toContain(
      'read back, it holds SFX_Other (SFX Other), where SFX_Retail (SFX Retail) was predicted. ' +
        "The target org's automation sets the record type, among what still ran " +
        'on Opportunity: Flow: Set Type.',
    );
    expect(differs.className).toContain('text-status-warning');
  });

  it('says nothing of the record type when every record created carried its own', () => {
    const result = { recordTypeGiven: undefined };

    expect(hasWrittenLines(result)).toBe(false);
    render(<SyncWrittenLines result={result} testId="lines" />);
    expect(screen.queryByTestId('lines-recordType')).toBeNull();
  });

  it('says what became of the lookups an earlier run left owed: set, left as found, still lacking with why and the target’s words', () => {
    const result = {
      lookupsFromEarlierRuns: {
        set: 2,
        held: 1,
        gone: 1,
        kept: [
          { records: 1, reason: 'parentNotCopied' as const },
          {
            records: 3,
            reason: 'unread' as const,
            refusal: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
          },
        ],
        fields: ['Primary_Contact__c'],
      },
    };
    render(<SyncWrittenLines result={result} testId="lines" />);

    expect(hasWrittenLines(result)).toBe(true);
    expect(screen.getByTestId('lines-owedSet').textContent).toBe(
      '2 records an earlier run left without Primary_Contact__c: set now.',
    );
    expect(screen.getByTestId('lines-owedHeld').textContent).toBe(
      '1 record an earlier run left without Primary_Contact__c held a value by now: left as it was.',
    );
    expect(screen.getByTestId('lines-owedGone').textContent).toBe(
      '1 record an earlier run left without Primary_Contact__c is no longer in the target org, ' +
        'or is hidden from the user the run writes as: owed no longer.',
    );
    expect(screen.getByTestId('lines-owed-parentNotCopied').textContent).toBe(
      '1 record an earlier run left without Primary_Contact__c still lacks it: the record it ' +
        'names has no copy in the target org yet: a run that copies it sets it, or set it by ' +
        'hand and the next run leaves it as it is.',
    );
    expect(screen.getByTestId('lines-owed-unread').textContent).toBe(
      '3 records an earlier run left without Primary_Contact__c still lack it: it could not be ' +
        'read in the target org, so nothing was set; it stays owed until a run can read it. ' +
        "The target's words: REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.",
    );
  });

  it('says nothing of the lookups owed when every one was set and none is left', () => {
    render(
      <SyncWrittenLines
        result={{
          lookupsFromEarlierRuns: { set: 1, held: 0, kept: [], fields: ['Primary_Contact__c'] },
        }}
        testId="lines"
      />,
    );

    expect(screen.queryByTestId('lines-owedHeld')).toBeNull();
    expect(screen.queryByTestId('lines-owed-notSet')).toBeNull();
  });

  it('says it in the language of the panel', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });

    render(
      <SyncWrittenLines
        result={{
          lookupsLeftOut: [{ records: 2, fields: ['OwnerId'], reason: 'notInTarget' }],
          lookupsFromEarlierRuns: {
            set: 0,
            held: 0,
            kept: [{ records: 2, reason: 'notReached' }],
            fields: ['Primary_Contact__c'],
          },
        }}
        testId="lines"
      />,
    );

    expect(screen.getByTestId('lines-notInTarget').textContent).toBe(
      fr.sync.written.notInTarget_other.replace('{{count}}', '2').replace('{{fields}}', 'OwnerId'),
    );
    expect(screen.getByTestId('lines-owed-notReached').textContent).toBe(
      fr.sync.written.owedKept_other
        .replace('{{count}}', '2')
        .replace('{{fields}}', 'Primary_Contact__c')
        .replace('{{why}}', fr.sync.written.owedWhy.notReached),
    );
  });
});
