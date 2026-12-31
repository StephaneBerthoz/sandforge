import { describe, expect, it } from 'vitest';

import { isAPhoneUnder } from './phoneKeys.js';

const PARIS = '33612345678';
const NEW_YORK = '2125550147';

describe('isAPhoneUnder', () => {
  it.each(['msisdn', 'mobilePhone', 'phonenumber', 'Fax__c', 'caller', 'callerId', 'wa_id'])(
    'takes what stands under %s for a phone, whatever its digits begin with',
    (key) => {
      for (const digits of [PARIS, NEW_YORK, '612345678', '4915123456789', '1512345678']) {
        expect(isAPhoneUnder(key, digits), digits).toBe(true);
      }
    },
  );

  it('asks of a mobile, a thing sold and counted, the digits of one', () => {
    for (const digits of [PARIS, NEW_YORK, '1512345678', '4915123456789']) {
      expect(isAPhoneUnder('Mobile__c', digits), digits).toBe(true);
    }
    for (const digits of ['123456789', '1073741824', '1767225600000', '20261231143005']) {
      expect(isAPhoneUnder('mobile', digits), digits).toBe(false);
    }
  });

  it.each(['from', 'to', 'recipient', 'senders', 'contact', 'sms', 'destinationNumber', 'home'])(
    'takes ten digits or more under %s for a phone, but for a time or a day',
    (key) => {
      expect(isAPhoneUnder(key, PARIS)).toBe(true);
      expect(isAPhoneUnder(key, NEW_YORK)).toBe(true);
      expect(isAPhoneUnder(key, '12125550147')).toBe(true);
      for (const digits of ['12345678', '1767225600', '1767225600000', '20261231143005']) {
        expect(isAPhoneUnder(key, digits), digits).toBe(false);
      }
    },
  );

  it.each(['number', 'user', 'customer', 'recipient_id', 'contactId'])(
    'asks a mobile after the code of its country of what stands under %s',
    (key) => {
      for (const digits of [PARIS, '447700900123', '4915123456789', '5511987654321']) {
        expect(isAPhoneUnder(key, digits), digits).toBe(true);
      }
      for (const digits of [NEW_YORK, '7004512345', '20045123456', '1767225600']) {
        expect(isAPhoneUnder(key, digits), digits).toBe(false);
      }
    },
  );

  it('reads a number as a phone where what stands before it speaks of phones', () => {
    expect(isAPhoneUnder('number', NEW_YORK, '{"phones":[{"type":"home",')).toBe(true);
    expect(isAPhoneUnder('number', NEW_YORK, '{"invoice":{"type":"credit",')).toBe(false);
  });

  it('leaves what says when, how long or how many, and the id of anything else', () => {
    for (const key of [
      'id',
      'orderId',
      'amount',
      'calledAt',
      'phoneId',
      'phone_type',
      'callDuration',
      'smsCount',
      'fromDate',
      'customerNumberCount',
    ]) {
      for (const digits of [NEW_YORK, '7004512345']) {
        expect(isAPhoneUnder(key, digits), key).toBe(false);
      }
    }
    expect(isAPhoneUnder('id', PARIS)).toBe(false);
    expect(isAPhoneUnder('bytes', PARIS)).toBe(false);
  });
});
