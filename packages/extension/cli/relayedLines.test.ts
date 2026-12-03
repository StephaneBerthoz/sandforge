import { describe, expect, it } from 'vitest';
import { bothRelays, lineRelay, withoutRecordIds } from './relayedLines.js';

describe('withoutRecordIds', () => {
  it('relays a record Id of 15 characters and one of 18 as a count, Ids next to each other as one', () => {
    expect(withoutRecordIds('      003xx0000000001AAA: FirstName "Nico"')).toBe(
      '      [1 record Id]: FirstName "Nico"',
    );
    expect(withoutRecordIds('kept 003xx0000000001 as it was')).toBe('kept [1 record Id] as it was');
    expect(withoutRecordIds('refused: 003xx0000000002, a0Bxx0000000003AAB; 003xx0000000004.')).toBe(
      'refused: [3 record Ids].',
    );
    expect(withoutRecordIds('003xx0000000001AAA and then 001xx0000000002')).toBe(
      '[1 record Id] and then [1 record Id]',
    );
  });

  it('never takes the name of an object or a field for an Id, nor anything longer or shorter, nor the Organization Id', () => {
    const names =
      'Contact.HasOptedOutOfEmail Contact.OtherPostalCode Contact.EmailBouncedReason ' +
      'Account.Ref_Code_12345__c AccountContactRelation Field1234567890__c';
    expect(withoutRecordIds(names)).toBe(names);
    const others =
      'snapshot cli-dataops-anonymize-1796305384800-2r4dg1-snapshot, checkpoint ' +
      'ck-20261203-133437-x8uq, run 9800bd71-1d2c-4e5f-8a9b-0c1d2e3f4a5b, ' +
      'phone +33639989209, sha256 d6762d70aa11bb22cc33dd44ee55ff66, org 00Dxx0000001234EAA';
    expect(withoutRecordIds(others)).toBe(others);
  });
});

describe('lineRelay', () => {
  it('lets out whole lines only, a line cut inside an Id read whole, and the last one at the end', () => {
    const out: string[] = [];
    const relay = lineRelay((text) => out.push(text), withoutRecordIds);

    relay.write('first 003xx00000');
    relay.write('00001AAA line\nsecond');
    relay.write(' line\nlast, no line end');
    expect(out).toEqual(['first [1 record Id] line\n', 'second line\n']);
    relay.end();

    expect(out).toEqual(['first [1 record Id] line\n', 'second line\n', 'last, no line end']);
  });

  it('holds back a line the relay lets nothing out of, the others in turn through each relay', () => {
    const out: string[] = [];
    const relay = lineRelay(
      (text) => out.push(text),
      bothRelays((line) => (line.includes('drop') ? undefined : line), withoutRecordIds),
    );

    relay.write('keep 003xx0000000001\ndrop 003xx0000000002\nkeep too\n');
    relay.end();

    expect(out).toEqual(['keep [1 record Id]\n', 'keep too\n']);
  });
});
