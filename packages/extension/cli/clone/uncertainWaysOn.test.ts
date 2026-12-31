import { describe, expect, it } from 'vitest';
import { waysOnWords } from './uncertainWaysOn.js';

const CONTACT = '003000000000007AAA';

describe('waysOnWords', () => {
  it('says of a record named what to do when the run made it and when someone else did, neither leaving a double', () => {
    const said = waysOnWords({ alike: [{ objectApiName: 'Contact', ids: [CONTACT] }] }, 'TGT', 1);

    expect(said).toBe(
      `Look at the record(s) of the same values in TGT: Contact ${CONTACT}. Those the run's ` +
        'calls made: delete them there, then run the same --resume again, which writes their ' +
        'rows. Those someone else made: run the same --resume with --write-uncertain, which ' +
        'writes the rows beside them. --remove the run leaves them where they are.',
    );
  });

  it('says how to look for the rows no record is named of, and that one may then be there twice', () => {
    const lookFor =
      "records of those objects the run's user created in TGT as the run stopped; run the same " +
      '--resume with --write-uncertain to write those rows all the same (one already there is ' +
      'then there twice), or --remove the run.';

    expect(waysOnWords({}, 'TGT', 2)).toBe(`Look at the ${lookFor}`);
    const both = waysOnWords(
      {
        alike: [
          { objectApiName: 'Contact', ids: [CONTACT] },
          { objectApiName: 'Case', ids: [] },
        ],
      },
      'TGT',
      3,
    );
    expect(both).toContain(`TGT: Contact ${CONTACT}. Those`);
    expect(both).toContain(`Look at the other ${lookFor}`);
  });
});
