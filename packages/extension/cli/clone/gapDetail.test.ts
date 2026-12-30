import { describe, expect, it } from 'vitest';
import type { ForgeGap } from '@sandforge/shared';
import { gapDetail, sentAgainWords } from './gapDetail.js';
import { simulationGapLines } from '../sandforge-clone.js';
import { collisionGapOf, notLinkedNote } from '../../src/modules/forge/uniquePersonalFields.js';

/** A gap as a simulation finds it, its id and source as the run gives them. */
function found(gap: Omit<ForgeGap, 'id' | 'source'>): ForgeGap {
  return {
    ...gap,
    id: `${gap.kind}|${gap.objectApiName}|${gap.field ?? ''}||`,
    source: 'simulation',
  };
}

/** What `notLinkedNote` says of `field`, as a clause of the gap's line. */
function asAClause(field: string): string {
  const note = notLinkedNote(field);
  return `${note.charAt(0).toLowerCase()}${note.slice(1).replace(/\.$/, '')}`;
}

describe('gapDetail', () => {
  it('says why a real run links none of the rows a value it writes itself collides on, in the words of the refusal it leaves them with', () => {
    // A field the run anonymizes, its value already held by the target.
    const gap = found(
      collisionGapOf('Contact', 'Email__c', { rows: 3, colliding: 2 }, new Set(['Email__c'])),
    );

    expect(gapDetail(gap)).toBe(` (2 value(s) already in the target; ${asAClause('Email__c')})`);
    expect(gapDetail(gap)).toContain(
      'not linked to the record the target names: Email__c is a field the run anonymizes or cuts',
    );
    // Linked is said of a field written as read alone.
    expect(gapDetail(gap)).not.toContain('a real run links each row');
  });

  it('says a number the run drew, the target holding it, in the words of the refusal of a contact point', () => {
    const gap = found(
      collisionGapOf('Contact', 'Mobile__c', {
        rows: 1,
        colliding: 1,
        held: new Set(['0639981234']),
        payloads: [{ Mobile__c: '0639981234' }],
        built: [{ source: {}, cleaned: {}, nullifiedFks: [], contactPointsDrawn: ['Mobile__c'] }],
      }),
    );
    const note = notLinkedNote('Mobile__c', 'contact-point');

    expect(gapDetail(gap)).toContain(`${note.charAt(0).toLowerCase()}${note.slice(1, -1)}`);
    expect(gapDetail(gap)).not.toContain('anonymizes or cuts');
  });

  it('says a number kept for fiction the source held is linked by the name alone', () => {
    const gap = found(
      collisionGapOf('Contact', 'Mobile__c', {
        rows: 1,
        colliding: 1,
        held: new Set(['0639981234']),
        payloads: [{ Mobile__c: '0639981234' }],
      }),
    );

    expect(gapDetail(gap)).toContain(
      'a real run links each row to the record the target holds; one holding a phone number kept ' +
        'for fiction only when that record carries its name, and refuses it otherwise',
    );
  });

  it('says a number kept for fiction meets a name the run replaces, never a value the run wrote', () => {
    const gap = found(
      collisionGapOf(
        'Contact',
        'Mobile__c',
        {
          rows: 1,
          colliding: 1,
          held: new Set(['0639981234']),
          payloads: [{ LastName: 'Person 4', Mobile__c: '0639981234' }],
          built: [
            {
              source: {},
              cleaned: { LastName: 'Read', Mobile__c: '0639981234' },
              nullifiedFks: [],
            },
          ],
        },
        new Set(['LastName', 'Mobile__c']),
      ),
    );

    expect(gap.severity).toBe('blocking');
    expect(gapDetail(gap)).toBe(
      ' (1 value(s) already in the target; a real run links a row holding a phone number kept ' +
        'for fiction only to a record that carries the name read, and refuses it otherwise: this ' +
        'run replaces the names, so nothing tells whether that record is its copy)',
    );
  });

  it('says a value written as read is linked, as before', () => {
    const gap = found(collisionGapOf('Account', 'Ext_Id__c', { rows: 1, colliding: 1 }));

    expect(gapDetail(gap)).toBe(
      ' (1 value(s) already in the target; a real run links each row to the record the target holds)',
    );
  });

  it('says what the rest of a detail says, and nothing for a gap without one', () => {
    expect(
      gapDetail(
        found({
          kind: 'value_too_long',
          severity: 'blocking',
          objectApiName: 'Case',
          field: 'Subject',
          rows: 2,
          detail: { length: 80, longest: 112 },
          decisions: ['truncate'],
        }),
      ),
    ).toBe(' (longest 112 of 80 characters)');
    expect(
      gapDetail(
        found({
          kind: 'required_field_missing',
          severity: 'blocking',
          objectApiName: 'Case',
          rows: 1,
          decisions: ['ignore'],
        }),
      ),
    ).toBe('');
  });
});

describe('a validation rule of the lookups the run fills in last', () => {
  it('says the records it refuses then, and those it may', () => {
    const rule = found({
      kind: 'validation_rule',
      severity: 'warning',
      objectApiName: 'Contact',
      field: 'ReportsToId',
      value: 'Title_First',
      rows: 5,
      detail: { secondPassLookups: ['ReportsToId'], secondPassRefused: 3, secondPassUnknown: 2 },
      decisions: ['ignore'],
    });

    expect(simulationGapLines([rule])[1]).toBe(
      '  [warning] Contact.ReportsToId  validation_rule "Title_First": 5 record(s) (refuses 3 ' +
        'record(s) as the run fills in ReportsToId once every record is written, which stay ' +
        'without what the rule refused; may refuse 2 record(s) as the run fills in ReportsToId ' +
        'once every record is written: its formula cannot be evaluated before the run)',
    );
  });
});

describe('the line of a dry run that says the gap', () => {
  it('names the rows a real run will not link, and why', () => {
    const gap = found(
      collisionGapOf('Contact', 'Email__c', { rows: 3, colliding: 2 }, new Set(['Email__c'])),
    );

    const [, line] = simulationGapLines([gap]);

    expect(line).toBe(
      `  [${gap.severity}] Contact.Email__c  unique_value_collision: 3 record(s) ` +
        `(2 value(s) already in the target; ${asAClause('Email__c')})`,
    );
  });
});

describe('sentAgainWords', () => {
  const refusedOn = (detail: ForgeGap['detail']): ForgeGap => ({
    id: 'x',
    kind: 'rehearsal_refusal',
    severity: 'warning',
    source: 'rehearsal',
    objectApiName: 'Contact',
    rows: 1,
    detail,
    decisions: ['ignore'],
  });

  it('says the other forms a real run tries before it writes the row without the field', () => {
    expect(sentAgainWords(refusedOn({ otherFormsFirst: true, writtenWithoutTheField: true }))).toBe(
      ' (a real run first tries it again with another form of the address or the number, which ' +
        'reaches no one either, then without the field unless the target requires it)',
    );
    expect(sentAgainWords(refusedOn({ writtenWithoutTheField: true }))).toBe(
      ' (a real run writes it again without the field)',
    );
    expect(sentAgainWords(refusedOn({ statusCode: 'X' }))).toBe('');
  });

  it('names the fields a rule that names none reads', () => {
    expect(sentAgainWords(refusedOn({ readsUnreachable: ['Email', 'Phone'] }))).toContain(
      ' (its rule reads Email, Phone, which the run writes unreachable: ',
    );
  });
});
