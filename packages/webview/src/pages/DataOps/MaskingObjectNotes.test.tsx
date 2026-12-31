import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../../i18n';
import { MaskingObjectNotes } from './MaskingObjectNotes';
import { readMaskingObjectNotes } from './readMaskingObjectNotes';

afterEach(cleanup);

describe('MaskingObjectNotes', () => {
  it('says what the records hold where the org refused a phone or an email as the template masks it', () => {
    const answer = {
      objects: [
        {
          objectApiName: 'Contact',
          contactPoints: [
            { field: 'Phone', kind: 'phone', otherForm: 1240, emptied: 1 },
            { field: 'Email', kind: 'email', otherForm: 1, emptied: 0 },
          ],
        },
        { objectApiName: 'Lead', notMasked: 0 },
      ],
    };

    render(<MaskingObjectNotes said={readMaskingObjectNotes(answer)} />);

    const lines = [...screen.getByTestId('anonymize-object-notes').children].map(
      (line) => line.textContent,
    );
    expect(lines).toEqual([
      'The org refused Contact.Phone as the template masks it on 1,240 records, which now hold a phone number kept for fiction there.',
      'The org refused every value tried in Contact.Phone on 1 record: the field is empty there, and the rest of the record is masked.',
      'The org refused Contact.Email as the template masks it on 1 record, which now holds another address that reaches nobody.',
    ]);
  });

  it('names the texts cut to the length of their field, with their records', () => {
    const answer = {
      objects: [
        { objectApiName: 'Case', textsCut: { Subject: 1240, Notes__c: 2 } },
        { objectApiName: 'Lead' },
      ],
    };

    render(<MaskingObjectNotes said={readMaskingObjectNotes(answer)} />);

    expect(screen.getByTestId('anonymize-object-notes').textContent).toBe(
      'Texts cut to the length of their field, their end left out, with how many records of each: Case.Subject (1,240), Case.Notes__c (2). An org refuses a longer text, and a made-up address or number can be longer than the one it replaces.',
    );
  });

  it('counts the records no one may change, and says what is left to do of them', () => {
    const answer = {
      objects: [{ objectApiName: 'EmailMessage', total: 1, notMasked: 2, neverChanged: 2 }],
    };

    render(<MaskingObjectNotes said={readMaskingObjectNotes(answer)} />);

    const [counted, way] = [...screen.getByTestId('anonymize-object-notes').children].map(
      (line) => line.textContent,
    );
    expect(counted).toContain('Not masked: 2 EmailMessage');
    expect(way).toContain('delete the emails of the org, all of them');
  });

  it('says how many records of the backup of an object had left the org, or the filter', () => {
    const answer = {
      objects: [
        { objectApiName: 'Contact', total: 1240, leftSince: 1238 },
        { objectApiName: 'Lead', leftSince: 1 },
        { objectApiName: 'Case', total: 3 },
      ],
    };

    render(<MaskingObjectNotes said={readMaskingObjectNotes(answer)} />);

    const said = [...screen.getByTestId('anonymize-object-notes').children].map(
      (line) => line.textContent,
    );
    expect(said).toEqual([
      "1,238 Contact records of the backup had left the org, or the run's filter, when the run read what to mask: they were not masked.",
      "1 Lead record of the backup had left the org, or the run's filter, when the run read what to mask: it was not masked.",
    ]);
  });

  it('says how many records had changed since the backup read them, and what a restore gives of each', () => {
    const answer = {
      objects: [
        { objectApiName: 'Contact', changedSince: 1204, changedUnsure: 1 },
        { objectApiName: 'Lead', changedSince: 0 },
      ],
    };

    render(<MaskingObjectNotes said={readMaskingObjectNotes(answer)} />);

    const said = [...screen.getByTestId('anonymize-object-notes').children].map(
      (line) => line.textContent,
    );
    expect(said).toEqual([
      '1,204 Contact records had changed since the backup read them: the values they held last are kept with the backup, and a restore gives those back.',
      '1 Contact record held, in some fields, other values than the backup, and nothing tells whether someone typed them or a masking put them there: they are kept with the backup, whose export shows them, and a restore gives those fields their first values back.',
    ]);
  });

  it('says how many copies of events in invitees’ calendars were left to Salesforce', () => {
    const said = (copies: number): string | null => {
      const answer = { objects: [{ objectApiName: 'Event', nothingToMask: copies, copies }] };
      render(<MaskingObjectNotes said={readMaskingObjectNotes(answer)} />);
      const { textContent } = screen.getByTestId('anonymize-object-notes');
      cleanup();
      return textContent;
    };

    expect(said(1240)).toBe(
      '1,240 copies of events in invitees’ calendars were not written: Salesforce writes them with the event.',
    );
    expect(said(1)).toBe(
      '1 copy of an event in an invitee’s calendar was not written: Salesforce writes it with the event.',
    );
  });

  it('says which copies of events kept what they held, or were not read again, and what masks them', () => {
    const left = { objectApiName: 'Event', copies: 5, copiesLeft: 3, copiesNotRead: 1 };

    render(<MaskingObjectNotes said={readMaskingObjectNotes({ objects: [left] })} />);

    const said = [...screen.getByTestId('anonymize-object-notes').children].map(
      (line) => line.textContent,
    );
    expect(said.slice(1)).toEqual([
      '2 copies of events in invitees’ calendars still hold what the masking was to replace: Salesforce writes a copy with its event alone. Mask the event itself, or widen the filter to take it in.',
      '1 copy of an event in an invitee’s calendar was not read again once the events were written, and may still hold what the masking was to replace. Verify the masking, or mask the events again.',
    ]);
  });

  it('names the objects in which the run could not tell whom the masked texts are about, with what finds and takes out the names', () => {
    const answer = { status: 'partial', namesNotRead: ['Case', 'Contact', 3], objects: [] };

    render(<MaskingObjectNotes said={readMaskingObjectNotes(answer)} />);

    expect(screen.getByTestId('anonymize-object-notes').textContent).toBe(
      'The run could not tell, in Case, Contact, whom the masked texts are about: names may stay in those texts. Verify the masking finds them, when the values were kept in a backup first. To take them out, restore that backup, let the connected user read Case, Contact, and apply again; or mask those fields with a method that replaces them whole, Nullify or Constant.',
    );
  });

  it('says of a field the org took no such value in what the records hold there, before the records that had left', () => {
    const answer = {
      objects: [
        {
          objectApiName: 'Contact',
          leftSince: 1,
          values: [
            {
              field: 'Passport__c',
              method: 'mask',
              by: 'duplicate',
              madeUp: 0,
              emptied: 2,
              kept: 0,
              methods: ['nullify', 'hash', 'fake'],
            },
          ],
        },
      ],
    };

    render(<MaskingObjectNotes said={readMaskingObjectNotes(answer)} />);

    const said = [...screen.getByTestId('anonymize-object-notes').children].map(
      (line) => line.textContent,
    );
    expect(said).toHaveLength(2);
    expect(said[0]).toBe(
      'Contact.Passport__c: another record holds what Mask writes, and the org takes each value once. 2 records hold nothing there. Method to give the field in a template: Nullify, Hash, Fake.',
    );
  });

  it('says nothing of a masking the org took whole, nor of an answer that is not one', () => {
    for (const answer of [
      null,
      {},
      { objects: 'none', namesNotRead: 'Case' },
      { objects: [null, { contactPoints: 3 }] },
    ]) {
      const { container } = render(<MaskingObjectNotes said={readMaskingObjectNotes(answer)} />);
      expect(container.textContent).toBe('');
      cleanup();
    }
  });

  it('says where names from before the masking may stay that it does not read', () => {
    render(
      <MaskingObjectNotes said={readMaskingObjectNotes({ namesElsewhere: ['Contact', 'Lead'] })} />,
    );
    expect(screen.getByTestId('anonymize-object-notes').textContent).toMatch(
      /^Other records may still hold names from before: where a lookup at Contact, Lead changed/,
    );
  });

  it('says that the feed of what the org does not follow now was not read, and how to read it', () => {
    render(
      <MaskingObjectNotes said={readMaskingObjectNotes({ feedsNotFollowed: ['Case', 'Lead'] })} />,
    );
    expect(screen.getByTestId('anonymize-object-notes').textContent).toMatch(
      /^The feed of Case, Lead was not read: the org does not follow these objects now\..*turn on feed tracking for these objects in Setup, then verify the masking/,
    );
  });

  it('says that the history of the activities it masked was not read', () => {
    render(<MaskingObjectNotes said={readMaskingObjectNotes({ activitiesElsewhere: ['Task'] })} />);
    expect(screen.getByTestId('anonymize-object-notes').textContent).toMatch(
      /^Where Setup tracks the history of activities, it keeps the values from before of the fields it tracks of Task/,
    );
  });
});
