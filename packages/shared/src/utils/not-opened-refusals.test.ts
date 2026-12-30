import { describe, expect, it } from 'vitest';
import { notOpenedRefusals } from './not-opened-refusals';
import { wordsIn } from './wordings';

const EXPIRED =
  'UAT was not reached. The certificate presented for acme.my.salesforce.com is not valid on the ' +
  'date of this machine (CERT_HAS_EXPIRED). Set the date and the time of this machine right. If ' +
  'they are, ask whoever runs the proxy or the antivirus that opens its connections to renew that ' +
  'certificate. Then try again.';

describe('notOpenedRefusals', () => {
  it('says each by the keys the catalogue words it with, the org named', () => {
    expect(wordsIn(EXPIRED, notOpenedRefusals())).toEqual([
      { key: 'errors.certificateExpired.named', params: { org: 'UAT' } },
      { key: 'errors.certificateExpired.action', params: { org: 'UAT' } },
    ]);
    expect(notOpenedRefusals()).toHaveLength(5);
  });

  it('ends on what the refusal does', () => {
    const end = { key: 'dataopsEmpty.refused.untyped', said: 'SandForge empties no such org.' };
    expect(
      wordsIn(`${EXPIRED} ${end.said}`, notOpenedRefusals(end))?.map(({ key }) => key),
    ).toEqual([
      'errors.certificateExpired.named',
      'errors.certificateExpired.action',
      'dataopsEmpty.refused.untyped',
    ]);
    expect(wordsIn(`${EXPIRED} ${end.said}`, notOpenedRefusals())).toBeUndefined();
  });
});
