/**
 * What a text writes in another form than its letters, redacted as its letters
 * are: through the two redactions every engine calls.
 */
import { createHmac } from 'node:crypto';
import type { AnonymizationMethod, DataOpsAnonymizationRule } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText, type KnownValue, type NamesAround } from './textRedaction.js';

const digest = (input: string): string => createHmac('sha256', 'key').update(input).digest('hex');

/** What the record of the text holds. */
const KNOWN: readonly KnownValue[] = [
  { original: 'Zélmirande', masked: 'Grace', field: 'FirstName' },
  { original: 'Quorvath', masked: 'Ashfield', field: 'LastName' },
  { original: 'zq@acme.example', masked: 'grace@example.invalid', field: 'Email' },
  { original: '+33 6 12 34 56 78', masked: '+33639981234', field: 'Phone' },
];

/** Someone else the run copies. */
function around(): NamesAround {
  const names = new RunNames();
  names.addPerson({ id: '003000000000009AAA', first: 'Astrid', last: 'Lindqvist' }, () => ({
    first: 'Rory',
    last: 'Hale',
  }));
  return names.around({ Id: '500000000000001AAA' });
}

/** A text as a run that anonymizes everything writes it. */
const redacted = (text: string): string =>
  redactText(text, { known: KNOWN, names: around(), digest, machines: true });

const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

describe('redactText, the encoded words of an email', () => {
  it('replaces the names they hold, and encodes again those words alone', () => {
    const headers = [
      `From: =?UTF-8?B?${base64('Zélmirande Quorvath')}?= <zq@acme.example>`,
      'To: =?iso-8859-1?Q?Z=E9lmirande?=\r\n =?iso-8859-1?Q?_Quorvath?=',
      'Subject: =?utf-8?Q?R=C3=A9union_avec_Astrid_Lindqvist?=',
      'X-Mailer: =?utf-8?q?L=E2=80=99agent_de_messagerie?=',
    ];
    expect(redacted(headers.join('\r\n'))).toBe(
      [
        `From: =?UTF-8?B?${base64('Grace Ashfield')}?= <grace@example.invalid>`,
        'To: =?iso-8859-1?Q?Grace?=\r\n =?iso-8859-1?Q?_Ashfield?=',
        'Subject: =?utf-8?Q?R=C3=A9union_avec_Rory_Hale?=',
        headers[3],
      ].join('\r\n'),
    );
  });

  it('replaces a name cut between two of them', () => {
    const text = '=?utf-8?Q?Pour_Quor?= =?utf-8?Q?vath_demain?=';
    expect(redacted(text)).toBe('=?utf-8?Q?Pour_Ashfield_demain?=');
  });

  it('copies nothing of one it cannot read, and goes on with the rest', () => {
    expect(redacted('From: =?x-unknown?Q?Z=E9lmirande?= (Quorvath)')).toBe(
      'From: [REDACTED] (Ashfield)',
    );
    expect(redacted('From: =?utf-8?B?%%%?= <info@shop.example>')).toMatch(
      /^From: \[REDACTED\] <redacted-[\da-f]{8}@example\.invalid>$/,
    );
  });

  it('leaves to the byte the headers nobody is in', () => {
    const text =
      'Subject: =?UTF-8?B?UmFwcGVsIGRlIGxhIHLDqXVuaW9u?=\r\n =?UTF-8?Q?_du_lundi_=C3=A0_midi?=\r\n' +
      'List-Id: =?utf-8?q?Nouvelles_de_l=27=C3=A9quipe?= <news.shop.example>\r\nA =? b ?= c';
    expect(redacted(text)).toBe(text);
  });

  it('are read in a text of one line too', () => {
    const subject = `TR: =?UTF-8?B?${base64('Dossier Quorvath, été')}?=`;
    expect(redactShortText(subject, { known: KNOWN, digest })).toBe(
      `TR: =?UTF-8?B?${base64('Dossier Ashfield, été')}?=`,
    );
    expect(redactShortText('TR: =?x-unknown?Q?abc?=', { digest })).toBe('TR: [REDACTED]');
    const other = `TR: =?UTF-8?B?${base64('Facture, été')}?=`;
    expect(redactShortText(other, { known: KNOWN, digest })).toBe(other);
  });
});

describe('redactText, the bodies of a raw message kept in a text', () => {
  const message = (plain: string, html: string, file: string): string =>
    [
      'Content-Type: multipart/mixed; boundary="part"',
      '',
      '--part',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      ...(base64(plain).match(/.{1,76}/g) ?? []),
      '--part',
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      html,
      '--part',
      'Content-Type: image/png',
      'Content-Transfer-Encoding: base64',
      '',
      file,
      '--part--',
    ].join('\r\n');
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0xff, 0x06, 0x12]).toString(
    'base64',
  );

  it('replaces what each says, in the encoding it had, and leaves a file', () => {
    const plain = (name: string, phone: string): string =>
      `Bonjour ${name},\nAstrid Lindqvist vous a appelé au ${phone}, été compris. Bien à vous.`;
    const written = message(
      plain('Zélmirande Quorvath', '06 12 34 56 78'),
      '<p>Bonjour <b>Z=C3=A9lmirande</b> Quor=\r\nvath, <a href=3D"mailto:zq@acme.example">=C3=A9crire</a></p>',
      image,
    );
    expect(redacted(written)).toBe(
      message(
        plain('Grace Ashfield', '+33639981234').replace('Astrid Lindqvist', 'Rory Hale'),
        '<p>Bonjour <b>Grace</b> Ashfield, <a href=3D"mailto:grace@example.invalid">=C3=A9crire</a></p>',
        image,
      ),
    );
  });

  it('leaves to the byte a message nobody is in', () => {
    const written = message(
      'Votre colis est arrivé.',
      '<p>Votre colis est arriv=C3=A9.</p>',
      image,
    );
    expect(redacted(written)).toBe(written);
  });

  it('replaces what quoted-printable writes of a name or an address, without its header', () => {
    expect(redacted('> Bonjour Z=C3=A9lmirande, zq=40acme.example =3D votre adresse')).toBe(
      '> Bonjour Grace, grace@example.invalid =3D votre adresse',
    );
  });
});

describe('what reads it', () => {
  const text = '=?utf-8?Q?Quorvath?= et =?x-unknown?Q?abc?=';
  const rule = (
    fieldApiName: string,
    method: AnonymizationMethod,
    config: DataOpsAnonymizationRule['config'] = {},
  ): DataOpsAnonymizationRule => ({ objectApiName: 'Case', fieldApiName, method, config });
  const maskedBy = (engine: AnonymizationEngine): unknown =>
    engine.anonymize(
      [{ Id: '500000000000001AAA', LastName: 'Quorvath', Description: text }],
      [rule('LastName', 'constant', { constantValue: 'Ashfield' }), rule('Description', 'redact')],
    )[0]['Description'];

  it('is a run that anonymizes everything', () => {
    expect(maskedBy(new AnonymizationEngine(undefined, 'key', true))).toBe(
      '=?utf-8?Q?Ashfield?= et [REDACTED]',
    );
  });

  it('is no run of rules someone wrote, which writes what it wrote', () => {
    const own = maskedBy(new AnonymizationEngine(undefined, 'key'));
    expect(own).toBe('=?utf-8?Q?Ashfield?= et =?x-unknown?Q?abc?=');
  });
});
