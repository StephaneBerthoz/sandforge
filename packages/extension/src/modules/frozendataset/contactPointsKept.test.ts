import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { contactPointsKeptAt, contactPointsKeptIn } from './contactPointsKept.js';
import type { FrozenManifest } from './manifest.js';
import { SasPathGuard } from './SasPathGuard.js';
import type { FrozenObjectData } from './types.js';

const REACH = {
  objects: 2,
  truncated: false,
  maxNodes: 50,
  unboundedObjects: [],
  filesLeftOut: [],
};

/** What a manifest's coverage says, beside how far its extraction reached. */
function manifestWith(
  coverage: Partial<NonNullable<FrozenManifest['coverage']>> | undefined,
): Pick<FrozenManifest, 'coverage'> {
  return coverage === undefined ? {} : { coverage: { ...REACH, ...coverage } };
}

/** One object of a dataset, its rows as the files hold them. */
function objectOf(
  objectApiName: string,
  ...rows: Array<Record<string, unknown>>
): FrozenObjectData {
  return {
    objectApiName,
    records: rows.map((fields, i) => ({ referenceId: `${objectApiName}-00000${i + 1}`, fields })),
  };
}

const emails = objectOf(
  'EmailMessage',
  { FromAddress: 'c1a2@example.invalid', ValidatedFromAddress: 'jane.doe@customer.example' },
  { FromAddress: 'd3e4@example.invalid', ValidatedFromAddress: 'desk@acme.example' },
  { FromAddress: 'f5a6@example.invalid', ValidatedFromAddress: '' },
);
const cases = objectOf(
  'Case',
  { Status: 'New', Origin: 'Desk +33 1 23 45 67 89', Subject: 'jane.doe@customer.example' },
  { Status: 'Closed', Origin: 'Web' },
);
const dataset = { objects: [cases, emails] };

const SENDERS = { field: 'EmailMessage.ValidatedFromAddress', kind: 'email', values: 2 };

describe('contactPointsKeptIn', () => {
  it('counts, by field its manifest says was kept without a rule, what reaches someone', () => {
    const manifest = manifestWith({
      keptWithoutARule: ['Case.Origin', 'Case.Status', 'EmailMessage.ValidatedFromAddress'],
    });

    expect(contactPointsKeptIn(dataset, manifest)).toEqual({
      contactPointsKept: [{ field: 'Case.Origin', kind: 'phone', values: 1 }, SENDERS],
    });
  });

  it("looks at an email's sender in a dataset whose manifest names no field kept", () => {
    expect(contactPointsKeptIn(dataset, manifestWith({}))).toEqual({
      contactPointsKept: [SENDERS],
    });
    expect(contactPointsKeptIn(dataset, manifestWith(undefined))).toEqual({
      contactPointsKept: [SENDERS],
    });
  });

  it('says nothing of a dataset frozen since, whose extraction says what it emptied', () => {
    // A person approved keeping the sender there: the rules file says it.
    expect(contactPointsKeptIn(dataset, manifestWith({ valuesNotKept: [] }))).toEqual({});
  });

  it('says nothing of one that holds none, nor of a checkpoint, which has no manifest', () => {
    expect(
      contactPointsKeptIn(
        { objects: [objectOf('Case', { Status: 'New', Origin: 'Web' })] },
        manifestWith({ keptWithoutARule: ['Case.Status', 'Case.Origin'] }),
      ),
    ).toEqual({});
    expect(contactPointsKeptIn(dataset, undefined)).toEqual({});
  });
});

describe('contactPointsKeptAt', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-contact-points-kept-'));
    fs.mkdirSync(path.join(dir, 'data'));
    fs.writeFileSync(path.join(dir, 'data', 'EmailMessage.json'), JSON.stringify(emails));
    fs.writeFileSync(path.join(dir, 'data', 'Case.json'), JSON.stringify(cases));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const kept = (manifest: Pick<FrozenManifest, 'coverage'>) =>
    contactPointsKeptAt(dir, manifest, new SasPathGuard());

  it('reads them from the files of the objects concerned', async () => {
    expect(
      await kept(
        manifestWith({ keptWithoutARule: ['Case.Status', 'EmailMessage.ValidatedFromAddress'] }),
      ),
    ).toEqual({ contactPointsKept: [SENDERS] });
  });

  it('names an object whose file cannot be read, which may hold some, and says nothing of one without a file', async () => {
    fs.writeFileSync(path.join(dir, 'data', 'Case.json'), '{"objectApiName":"Case","rec');
    // There, and no file the user may read.
    fs.mkdirSync(path.join(dir, 'data', 'Contact.json'));
    const manifest = manifestWith({
      keptWithoutARule: [
        'Account.Type',
        'Case.Origin',
        'Contact.Level__c',
        'EmailMessage.ValidatedFromAddress',
      ],
    });

    expect(await kept(manifest)).toEqual({
      contactPointsKept: [SENDERS],
      contactPointsUnread: ['Case', 'Contact'],
    });
  });

  it('names it where it is the only one looked at', async () => {
    fs.writeFileSync(path.join(dir, 'data', 'EmailMessage.json'), '');

    expect(await kept(manifestWith(undefined))).toEqual({ contactPointsUnread: ['EmailMessage'] });
  });

  it('opens no file of a dataset frozen since', async () => {
    fs.rmSync(path.join(dir, 'data'), { recursive: true });

    expect(
      await kept(manifestWith({ valuesNotKept: [], keptWithoutARule: ['Case.Status'] })),
    ).toEqual({});
  });
});
