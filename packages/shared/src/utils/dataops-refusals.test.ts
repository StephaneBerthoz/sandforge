import { describe, expect, it } from 'vitest';
import { dataOpsRefusalWordings, dataOpsRefusalWords } from './dataops-refusals.js';

describe('dataOpsRefusalWords', () => {
  it('tells a refusal by its key, with what it names', () => {
    expect(
      dataOpsRefusalWords(
        'Set set-1 is still open: its masking run stopped part way, and resumed it would mask ' +
          'again over what a restore puts back. Give it up first (Abandon), then restore it; or ' +
          'resume it to its end (Resume). Nothing was written.',
      ),
    ).toEqual([{ key: 'dataops.refused.setOpen', params: {} }]);
    expect(
      dataOpsRefusalWords(
        'Set set-1 holds no slice 9: its slices are 1, 2, 3. Nothing was written.',
      ),
    ).toEqual([{ key: 'dataops.refused.sliceUnknown', params: { slices: '9', here: '1, 2, 3' } }]);
  });

  it('tells a masking past one backup and its way, both named and counted', () => {
    expect(
      dataOpsRefusalWords(
        'Nothing was masked: Contact holds 12000 record(s), Lead holds 9000 record(s), more than ' +
          'the 5000 a snapshot holds of one object. Tick "Mask in slices" in the confirmation: ' +
          'Contact, Lead is then masked in 3 slices, each backed up just before it is masked; or ' +
          'raise sandforge.backup.maxRecordsPerObject in Settings (this run held 5000, 1,000,000 ' +
          'at most).',
      ),
    ).toEqual([
      { key: 'dataops.refused.pastOneBackup', params: { max: '5000' } },
      {
        key: 'dataops.refused.wayInSlicesOrCap',
        params: { names: 'Contact, Lead', number: '3' },
      },
    ]);
  });

  it('tells what a user may not write object by object', () => {
    expect(
      dataOpsRefusalWords(
        'CRUD_FLS_DENIED: nothing was written, as the connected user may not write all it would: ' +
          "fields [Email, Phone] of 'Contact' are not updateable; User lacks 'update' permission " +
          "on 'Lead'.",
      ),
    ).toEqual([
      {
        key: 'dataops.refused.access',
        params: {
          denied: [
            {
              key: 'dataops.refused.accessFields',
              params: { fields: '[Email, Phone]', apiName: 'Contact' },
            },
            { key: 'dataops.refused.accessObject', params: { apiName: 'Lead' } },
          ],
        },
      },
    ]);
  });

  it('says nothing of a refusal it does not know, whole or in part', () => {
    expect(dataOpsRefusalWords('UNABLE_TO_LOCK_ROW: unable to obtain exclusive access')).toBe(
      undefined,
    );
    expect(dataOpsRefusalWords('Nothing can be erased. Something else was said.')).toBe(undefined);
  });

  it('holds each sentence once', () => {
    const said = dataOpsRefusalWordings().map((each) => each.said);
    expect(new Set(said).size).toBe(said.length);
  });
});
