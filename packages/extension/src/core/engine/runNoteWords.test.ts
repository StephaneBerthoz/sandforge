import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { runNoteWordings, runNoteWords, type SyncNoteWords } from '@sandforge/shared';

import { fieldsLeftOutNote } from '../common/refusedFields.js';
import { rolesMadeAlikeWords } from '../common/platformRecords.js';
import {
  recordTypeBlockedMessage,
  recordTypeBlockedMessageWithoutMapping,
  type UnavailableRecordTypeUse,
} from '../metadata/recordTypeAvailability.js';
import {
  matchedOnTheRunsOwnNote,
  uncheckedRuleMatchNote,
} from '../../modules/forge/duplicateRuleMatch.js';
import { fictionalNumberNote } from '../../modules/forge/fictionalNumberLink.js';
import { waysOut, waysToWriteApart } from '../../modules/forge/refusalWaysOut.js';
import { notLinkedNote, unnamedRefusalNote } from '../../modules/forge/uniquePersonalFields.js';
import { relationsNotLookedUpNote } from '../../modules/seed/seedDirectRelations.js';
import { rolesNotLookedUpNote } from '../../modules/seed/seedPlatformRoles.js';
import { lockedRowsLine } from './lockedRows.js';

const SRC = path.join(__dirname, '..', '..');
/** Where the sentences of a run are written. */
const WRITERS = [
  'core',
  'bridge/handlers',
  'modules/autopilot',
  'modules/forge',
  'modules/frozendataset',
  'modules/seed',
  'modules/sync',
];
/** The shortest part of a sentence that tells it from another. */
const TELLING = 8;
/** What the source joins of two constants under a telling length, said by a function below. */
const JOINED = [
  "; or turn the target's duplicate rule off while the run writes, and it is written as a new record.",
  '", so there is nothing for ',
  'leave each of them out of ',
];

const USE: UnavailableRecordTypeUse = {
  objectApiName: 'Account',
  recordTypeId: '012000000000001AAA',
  developerName: 'Partner',
  name: 'Partner',
  inactive: false,
  recordCount: 3,
};
const optional = (): boolean => true;
const required = (): boolean => false;
const FIVE = ['A__c', 'B__c', 'C__c', 'D__c', 'E__c', 'F__c'];
const LOCKED = { refused: 5, sentAgain: 4, written: 2, stillLocked: 1, notSentAgain: 1 };

/** What a function writes whole, and the keys the panel says it by, one a sentence. */
const SAID: ReadonlyArray<readonly [said: string, keys: readonly string[]]> = [
  [fictionalNumberNote(['Phone'], 'other'), ['row.numberOther']],
  [fictionalNumberNote(['Phone', 'Fax'], 'replaced'), ['row.numberReplaced']],
  [fictionalNumberNote(['Phone'], 'nameless'), ['row.numberNameless']],
  [fictionalNumberNote(['Phone'], { unread: 'A: b (c).' }), ['row.numberUnread']],
  [
    `${notLinkedNote('Phone', 'contact-point')} ${waysOut('Account', ['Phone'], {
      byRule: false,
      drawn: new Set(['Phone']),
      mayBeLeftOut: optional,
    })}`,
    ['common.rowNote.notLinkedContact', 'row.toLink'],
  ],
  [
    unnamedRefusalNote('Account', ['Phone', 'Fax'], { byRule: false, mayBeLeftOut: optional }),
    ['row.unnamedRefusal', 'row.toLink'],
  ],
  [
    matchedOnTheRunsOwnNote('Account', ['Phone'], new Set(['Phone']), optional),
    ['row.ruleOnItsOwn', 'row.toLinkOrRuleOff'],
  ],
  [
    matchedOnTheRunsOwnNote('Account', FIVE, new Set(), optional),
    ['row.ruleOnItsOwn', 'row.toLinkOrRuleOff'],
  ],
  [
    matchedOnTheRunsOwnNote('Account', ['Name'], new Set(), required),
    ['row.ruleOnItsOwn', 'row.required', 'row.toWriteApart'],
  ],
  [
    matchedOnTheRunsOwnNote('Account', ['Fax'], new Set(), undefined, undefined, {
      payload: {},
      read: {},
    }),
    ['row.ruleOnBlank', 'row.toWriteApart'],
  ],
  [uncheckedRuleMatchNote('Account', ['Name']), ['row.ruleUnsaid', 'row.toWriteApart']],
  [
    waysToWriteApart('Account', ['Phone'], {
      byRule: true,
      mayBeLeftOut: optional,
      nameReplaced: true,
    }),
    ['row.toWriteApart', 'row.clonedBefore'],
  ],
  [recordTypeBlockedMessage(USE), ['type.closed', 'type.orMapIt']],
  [recordTypeBlockedMessage({ ...USE, inactive: true }), ['type.inactive', 'type.orMapIt']],
  [recordTypeBlockedMessage({ ...USE, unmapped: true }), ['type.missing', 'type.orMapIt']],
  [
    recordTypeBlockedMessage({ ...USE, unmapped: true, inactiveInSource: true }),
    ['type.inactiveInSource', 'type.mapIt'],
  ],
  [recordTypeBlockedMessageWithoutMapping(USE), ['type.closed']],
  [recordTypeBlockedMessageWithoutMapping({ ...USE, inactive: true }), ['type.inactive']],
  [recordTypeBlockedMessageWithoutMapping({ ...USE, unmapped: true }), ['type.missing']],
  [
    recordTypeBlockedMessageWithoutMapping({ ...USE, unmapped: true, inactiveInSource: true }),
    ['type.inactiveInSource', 'type.activateInBoth'],
  ],
  [rolesMadeAlikeWords(2, 'generated'), ['seed.rolesAlike']],
  [rolesNotLookedUpNote('A: b.'), ['seed.rolesNotLookedUpWhy']],
  [relationsNotLookedUpNote('A: b.'), ['seed.relationsNotLookedUp']],
  [`Contact: ${lockedRowsLine('record(s)', LOCKED)}.`, ['lock.sentAgain']],
  [
    fieldsLeftOutNote({
      rows: 3,
      fields: [
        { field: 'Tier__c', refusedBy: 'validation-rule', rows: 2, reason: 'Tier; or none, 2 x.' },
        {
          field: 'Kind__c',
          refusedBy: 'restricted-picklist',
          rows: 1,
          reason: 'bad value',
          replacedWith: 'New',
        },
      ],
    } as never),
    ['left.records', 'left.without', 'left.with'],
  ],
  [
    'Skipped: no Account record in the org matches "Name != null", so there is nothing for ' +
      'Contact to point at.',
    ['seed.noParentMatches'],
  ],
];

const keysOf = (words: readonly SyncNoteWords[] | undefined): string[] | undefined =>
  words?.map(({ key }) => key.replace(/^runNotes\./, ''));

describe('what a run writes on a results page, as the panel is told it', () => {
  /** Every source that writes a sentence, the pieces of a text joined as they are said. */
  let written = '';
  beforeAll(() => {
    written = WRITERS.flatMap((dir) =>
      readdirSync(path.join(SRC, dir), { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.ts') && !/\.(?:test|fixtures?)\.ts$/.test(file))
        .map((file) => readFileSync(path.join(SRC, dir, file), 'utf8')),
    )
      .join('\n')
      .replace(/(['"`])\s*\+\s*(?:\/\/[^\n]*\n\s*)*(['"`])/g, '')
      .replace(/\\(['"`])/g, '$1');
  });

  /** The first part of `text` no source writes, taken as pieces of a telling length at least. */
  const unwritten = (text: string): string | undefined => {
    let at = 0;
    while (at < text.length) {
      let least = 0;
      let most = text.length - at;
      while (least < most) {
        const middle = (least + most + 1) >> 1;
        if (written.includes(text.slice(at, at + middle))) least = middle;
        else most = middle - 1;
      }
      if (least < TELLING && at + least < text.length) return text.slice(at);
      at += least;
    }
    return undefined;
  };

  it('is written word for word in the sources of the run', () => {
    const lost = runNoteWordings()
      .flatMap((said) => said.split(/\{\{[^}]*\}\}|\[[^\]]*\]/))
      .filter((part) => part.trim().length >= TELLING && !JOINED.includes(part))
      .filter((part) => unwritten(part) !== undefined);
    expect(lost).toEqual([]);
  });

  it.each(SAID)('says: %s', (said, keys) => {
    expect(keysOf(runNoteWords(said)?.words)).toEqual(keys);
  });

  it('holds apart what the target said before, and the fields the refusal names after', () => {
    const refusal = 'DUPLICATE_VALUE: duplicate value found on record 001000000000001AAA.';
    expect(runNoteWords(`${refusal} ${fictionalNumberNote(['Phone'], 'other')} [Phone]`)).toEqual({
      before: `${refusal} `,
      words: [{ key: 'runNotes.row.numberOther', params: { fields: 'Phone' } }],
      after: ' [Phone]',
    });
  });
});
