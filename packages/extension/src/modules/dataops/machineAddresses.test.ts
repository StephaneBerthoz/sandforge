import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { machineAddressesIn, madeUpMachineAddress } from './machineAddresses.js';
import { redactText } from './textRedaction.js';

const digest = (input: string): string =>
  createHmac('sha256', 'run-key').update(input).digest('hex');

/** An address of a range kept for documentation, which no machine has. */
const MADE_UP = String.raw`(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}`;

/** The text as a masking of everything it recognizes writes it. */
const everything = (text: string): string => redactText(text, { digest, machines: true });
const standard = (text: string): string => redactText(text, { digest });

describe('the address of a machine in a text', () => {
  it('becomes another machine’s made up, in the headers of an email, never a phone number', () => {
    const headers =
      'Received: from mail.example (mail.example [203.0.113.7]) by mx.example; ' +
      'X-Originating-IP: [82.64.1.7] client-ip=209.85.220.41; CIP:40.92.1.5; H1:x';

    expect(everything(headers)).toMatch(
      new RegExp(
        String.raw`^Received: from mail\.example \(mail\.example \[${MADE_UP}\]\) by mx\.example; ` +
          String.raw`X-Originating-IP: \[${MADE_UP}\] client-ip=${MADE_UP}; CIP:${MADE_UP}; H1:x$`,
      ),
    );
    expect(everything(headers)).not.toMatch(/203\.0\.113\.7\]|82\.64|209\.85|40\.92|\+33/);
  });

  it('is the same wherever the run meets it, another for another, and never the one replaced', () => {
    const [first, again, other] = everything('[82.64.1.7] [82.64.1.7] [82.64.1.8]').split(' ');
    expect(again).toBe(first);
    expect(other).not.toBe(first);
    for (let host = 1; host < 255; host++) {
      const address = `203.0.113.${host}`;
      expect(madeUpMachineAddress(address, digest)).not.toBe(address);
    }
  });

  it('of sixteen bytes becomes one of the range kept for documentation too', () => {
    expect(everything('from x ([IPv6:2a01:e0a:1f:5c20:8d1:22ff:fe33:4455]) by y')).toMatch(
      /^from x \(\[IPv6:2001:db8::[\da-f]{1,4}:[\da-f]{1,4}\]\) by y$/,
    );
    const others = [
      'At 12:34:56, aa:bb:cc:dd:ee:ff answered',
      'SHA AB:CD:EF:01:23:45:67:89',
      'std::vector, dead::beef, ::1',
    ];
    for (const text of others) expect(everything(text)).toBe(text);
  });

  it('is read as it was outside the mode everything: a long one as a phone, no other', () => {
    expect(standard('Seen from 203.0.113.17 again')).toMatch(/^Seen from \+3363998\d{4} again$/);
    const others = '[82.64.1.7], [IPv6:2a01:e0a:1f::1]';
    expect(standard(others)).toBe(others);
  });

  it.each([
    'Version 10.21.113.77 installed',
    'Chrome/10.21.113.177 on Windows',
    'HeadlessChrome/10.21.113.177 Safari/10.21.113.178 Edg/10.21.113.179',
    'Mozilla/5.0 (X11) Version/10.21.113.177 OPR/10.21.113.178',
    'with Microsoft SMTP Server id 14.13.123.223; ok',
    'Upgraded from 4.2.1.0 to 4.2.2.0',
    'SQL Server 15.0.2.39',
    'See clause 4.1.2.3 and 4.1.2.4',
    'Mask 255.255.255.0, loopback [127.0.0.1]',
    'http://203.0.113.17/login',
    'Signed at 1.250.100.200 €',
  ])('leaves what has the shape of one and is none: %s', (text) => {
    expect(everything(text)).toBe(text);
  });

  it.each([
    ['app01/193.252.19.130', 'app01/'],
    ['relay=mail.example.com/193.252.19.130', 'relay=mail.example.com/'],
    ['Session id 193.252.19.130 closed', 'Session id '],
    ['Customer id: 193.252.19.130', 'Customer id: '],
    ['with ESMTP id 193.252.19.130', 'with ESMTP id '],
  ])('replaces one after an id, or after a name and a slash: %s', (text, before) => {
    const said = everything(text);
    expect(said).toMatch(new RegExp(String.raw`^\S.*\D${MADE_UP}(?: closed)?$`));
    expect(said.startsWith(before)).toBe(true);
    expect(said).not.toContain('193.252');
  });

  it.each([
    'Tel 212.123.45.67',
    'Ring 22.33.44.55 today',
    'Call +49 30.123.45.67',
    'Fax : 212.55.12.34',
  ])('leaves a phone written with dots a phone: %s', (text) => {
    expect(everything(text)).toMatch(/\+3363998\d{4}/);
  });

  it('gives the record’s own phone what the run writes there, whatever its shape', () => {
    const known = [{ original: '212.123.45.67', masked: '+33639980001' }];
    expect(redactText('Seen: 212.123.45.67', { digest, known, machines: true })).toBe(
      'Seen: +33639980001',
    );
  });

  it('reads the number written beside it apart', () => {
    expect(everything('ip 203.0.113.17 06 12 34 56 78')).toMatch(
      new RegExp(String.raw`^ip ${MADE_UP} \+3363998\d{4}$`),
    );
  });
});

describe('machineAddressesIn', () => {
  it('says where each stands, a version of the same shape among them as none to replace', () => {
    const text = 'v. 10.21.113.77 at 203.0.113.17';
    expect(machineAddressesIn(text)).toEqual([
      { start: 3, end: 15, replaced: false },
      { start: 19, end: 31, replaced: true },
    ]);
  });
});
