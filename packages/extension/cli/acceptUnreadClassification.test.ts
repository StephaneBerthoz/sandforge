import { REPLAY_MAX_OBJECTS } from '@sandforge/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { acceptUnreadWords } from '../src/core/precheck/unreadClassification.js';
import {
  ACCEPT_UNREAD_CLASSIFICATION_HELP,
  acceptUnreadClassificationOf,
  acceptingUnread,
  maskingUnreadRefusals,
} from './acceptUnreadClassification.js';

let said: string;

beforeEach(() => {
  said = '';
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    said += String(chunk);
    return true;
  });
  vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`exit ${String(code)}`);
  });
});

afterEach(() => vi.restoreAllMocks());

describe('acceptUnreadClassificationOf', () => {
  it('says nothing of a line without the flag', () => {
    expect(acceptUnreadClassificationOf(['--source', 'SRC', '--target', 'SB'])).toEqual({});
  });

  it('reads the objects of the flag, given once with several names or repeated, each one once', () => {
    expect(
      acceptUnreadClassificationOf([
        '--accept-unread-classification',
        'Contact, Dossier__c',
        '--dry-run',
        '--accept-unread-classification',
        'Contact,Lead',
      ]),
    ).toEqual({ acceptUnreadClassification: ['Contact', 'Dossier__c', 'Lead'] });
  });

  it.each([
    ['*', '*'],
    ['Contact,', ''],
    ["Contact';--", "Contact';--"],
    ['', ''],
  ])('refuses "%s", which names no object: they are accepted one by one', (value, wrong) => {
    expect(() => acceptUnreadClassificationOf(['--accept-unread-classification', value])).toThrow(
      'exit 2',
    );
    expect(said).toBe(
      '--accept-unread-classification takes the API names of objects, separated by commas, ' +
        `not "${wrong}". Run with --help.\n`,
    );
  });
});

describe('the list of a refusal, however long', () => {
  const named = (count: number) => Array.from({ length: count }, (_, i) => `Area_${i}__c`);

  it('is read whole, in flags no system refuses the length of', () => {
    const objects = named(REPLAY_MAX_OBJECTS);
    const words = acceptUnreadWords(objects);

    expect(Math.max(...words.map((word) => word.length))).toBeLessThan(128 * 1024);
    expect(acceptUnreadClassificationOf(words)).toEqual({ acceptUnreadClassification: objects });
  });

  it('is refused past the objects a replay takes', () => {
    const words = acceptUnreadWords(named(REPLAY_MAX_OBJECTS + 1));

    expect(() => acceptUnreadClassificationOf(words)).toThrow('exit 2');
    expect(said).toBe(
      '--accept-unread-classification takes 10000 objects at most, the most a replay writes, ' +
        'not 10001. Run with --help.\n',
    );
  });
});

describe('acceptingUnread', () => {
  it('leaves a configuration as it is when the line accepts nothing', () => {
    const config = { acceptUnreadClassification: ['Lead'] };
    expect(acceptingUnread(config, {})).toBe(config);
  });

  it('adds the objects of the line to those the configuration accepts, and leaves it unchanged', () => {
    const config = { acceptUnreadClassification: ['Lead'] };
    expect(acceptingUnread(config, { acceptUnreadClassification: ['Contact', 'Lead'] })).toEqual({
      acceptUnreadClassification: ['Lead', 'Contact'],
    });
    expect(config).toEqual({ acceptUnreadClassification: ['Lead'] });
  });
});

describe('maskingUnreadRefusals', () => {
  const message = 'INSUFFICIENT_ACCESS: insufficient access rights on object id';
  const plan = {
    classificationRefused: ['Contact', 'Lead', 'Case'].map((objectApiName) => ({
      objectApiName,
      message,
    })),
  };
  const counted = [
    { objectApiName: 'Contact', count: 4 },
    { objectApiName: 'Lead', count: 0 },
    // An object the org did not count may hold records.
    { objectApiName: 'Case', count: null },
  ];

  it('names in one refusal the objects the line does not accept, those with no record aside', () => {
    const [refusal, ...others] = maskingUnreadRefusals(plan, counted, { org: 'ORG' });
    expect(others).toEqual([]);
    expect(refusal.code).toBe('CLASSIFICATION_UNREAD');
    expect(refusal.message).toContain(`the fields of Contact, Case (${message})`);
    expect(refusal.message).toContain('--accept-unread-classification Contact,Case.');
  });

  it('is one for the objects the org did not search, whatever the line accepts and counted', () => {
    const line = { org: 'ORG', acceptUnreadClassification: ['Contact', 'Lead', 'Case'] };
    const searched = { ...plan, classifiedObjectsUnread: 'REQUEST_LIMIT_EXCEEDED' };
    const [refusal, ...others] = maskingUnreadRefusals(searched, counted, line);
    expect(others).toEqual([]);
    expect(refusal.code).toBe('CLASSIFICATION_UNREAD');
    expect(refusal.message).toMatch(/^ORG did not say which of its other objects .*: --object <Ob/);
    const both = maskingUnreadRefusals(searched, counted, { org: 'ORG' });
    expect(both).toHaveLength(1);
    expect(both[0].message).toContain('of Contact, Case (');
    expect(both[0].message).toContain('), nor which of its other objects');
  });

  it('is none once each is accepted, and for a masking of written rules', () => {
    const line = { org: 'ORG', acceptUnreadClassification: ['case', 'Contact'] };
    expect(maskingUnreadRefusals(plan, counted, line)).toEqual([]);
    expect(maskingUnreadRefusals(undefined, counted, { org: 'ORG' })).toEqual([]);
  });
});

describe('ACCEPT_UNREAD_CLASSIFICATION_HELP', () => {
  it('says what goes as read, the code, and the access that makes the flag needless', () => {
    const help = ACCEPT_UNREAD_CLASSIFICATION_HELP.replace(/\s+/g, ' ');
    expect(help).toContain('--accept-unread-classification <Object>[,<Object>...]');
    expect(help).toContain('is then written as read');
    expect(help).toContain('CLASSIFICATION_UNREAD');
    expect(help).toContain('View Setup and Configuration');
  });
});
