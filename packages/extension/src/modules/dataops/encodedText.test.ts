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
import { readingsOf } from './textAsRead.js';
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

  it('replaces a name whose characters are cut between them, as many as follow each other', () => {
    const cut = ['Pour_Z=C3', '=A9lmirande_l=27=C3', '=A9t=C3', '=A9'];
    const text = cut.map((part) => `=?utf-8?Q?${part}?=`).join('\r\n ');
    expect(redacted(text)).toBe('=?utf-8?Q?Pour_Grace_l=27=C3=A9t=C3=A9?=');
    // The last one is never finished: what it holds is told by none.
    expect(redacted(`${text.slice(0, text.lastIndexOf('=?'))}=?utf-8?Q?Quorvath?=`)).toBe(
      '[REDACTED]\r\n [REDACTED]\r\n [REDACTED]\r\n =?utf-8?Q?Ashfield?=',
    );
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

  it.each(['Quorvath', 'Quorvath\nZélmirande a rappelé', 'BONJOUR\nQUORVATH'])(
    'replaces what one pasted with its headers says once decoded: %j',
    (body) => {
      const headers = 'From: x\nContent-Transfer-Encoding: base64\n\n';
      const written = body.replace(/Quorvath/i, 'Ashfield').replace('Zélmirande', 'Grace');
      expect(redacted(headers + body)).toBe(headers + written);
      expect(readingsOf(headers + body).join('\n')).toContain(body.split('\n').at(-1));
    },
  );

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

describe('redactText, what a link writes escaped', () => {
  it.each([
    [
      'https://shop.example/?email=zq%40acme.example&step=2',
      'https://shop.example/?email=grace%40example.invalid&step=2',
    ],
    ['mailto:zq%40acme.example', 'mailto:grace%40example.invalid'],
    [
      'mailto:%7A%71%40acme.example?subject=Pour%20Z%C3%A9lmirande%20%26%20Astrid%20Lindqvist',
      'mailto:grace%40example.invalid?subject=Pour%20Grace%20%26%20Rory%20Hale',
    ],
    [
      'https://shop.example/?name=Z%C3%A9lmirande%20Quorvath&step=2',
      'https://shop.example/?name=Grace%20Ashfield&step=2',
    ],
    ['https://shop.example/?name=Zelmirande+Quorvath', 'https://shop.example/?name=Grace+Ashfield'],
    [
      'https://shop.example/?name=Astrid%20Lindqvist&by=astrid.lindqvist',
      'https://shop.example/?name=Rory%20Hale&by=Rory.Hale',
    ],
    // A link that holds another, escaped over.
    [
      'https://in.example/?to=https%3A%2F%2Fshop.example%2F%3Fe%3Dzq%2540acme.example%26n%3D1',
      'https://in.example/?to=https%3A%2F%2Fshop.example%2F%3Fe%3Dgrace%2540example.invalid%26n%3D1',
    ],
    ['tel:%2B33612345678', 'tel:%2B33639981234'],
  ])('replaces it, and writes it escaped: %s', (link, written) => {
    expect(redacted(link)).toBe(written);
    const page = (each: string): string =>
      `<p>Voir <a href="${each.replaceAll('&', '&amp;')}">ici</a></p>`;
    expect(redacted(page(link))).toBe(page(written));
  });

  it('writes a value with a space or a sign so that the link still holds together', () => {
    const known = [{ original: 'Quorvath', masked: "Van O'Hale & Co", field: 'LastName' }];
    expect(redactText('https://shop.example/quorvath/2', { known, digest, machines: true })).toBe(
      'https://shop.example/Van%20O%27Hale%20%26%20Co/2',
    );
  });

  it.each([
    'https://files.example/a%2Fb%2Fc/report%20final%20(2).pdf?download=1',
    'https://store.example/docs/2026/12/x.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=20261230T061200Z&X-Amz-SignedHeaders=host&X-Amz-Signature=9f3a0612345678d0c1e4b5a697887766554433221100ffeeddccbbaa99887766',
    'https://blob.example/c/a.zip?sv=2024-11-04&sig=mZ%2Fq8%2BdE0a%2FkQ%3D%3D&se=2026-12-31T00%3A00%3A00Z&sp=r',
    'https://org.example/lightning/r/Case/500000000000001AAA/view?ws=%2Flightning%2Fr%2F003000000000009AAA%2Fview',
    'https://login.example/authorize?redirect_uri=https%3A%2F%2Fapp.example%2Fcb%3Fx%3D1&state=eyJhIjoiMDYxMjM0NTY3OCJ9&nonce=0612345678',
    'https://t.example/ls/click?upn=u001.zq-2FaBc-2B40acme-3D-3D_x612345678',
    'https://maps.example/?q=48.8566%2C2.3522&z=12&t=%E2%82%AC100',
    'https://search.example/?q=100%25+coton+%26+lin&page=3',
    'https://wiki.example/wiki/%C3%89t%C3%A9_(saison)#L%27%C3%A9t%C3%A9',
    'https://old.example/caf%E9?x=%zz&y=%',
    'https://news.example/o/quorvathia/zelmiran?u=%40acme',
    'www.shop.example/p/0612345678-06%2012%2034?ref=mail%3Acampaign',
    'mailto:?subject=Votre%20commande%20n%C2%B0%2045&body=Bonjour%2C%0A',
    'https://cdn.example/%F0%9F%8E%81/%00%01/%0D%0A.gif',
  ])('leaves to the byte a link nobody is in: %s', (link) => {
    const text = `Voir ${link} puis <a href="${link}" title="100% coton">ici</a>, 20%20 de plus.`;
    expect(redacted(text)).toBe(text);
  });
});

describe('redactShortText, what a link holds', () => {
  const short = (text: string): string =>
    redactShortText(text, { known: KNOWN, names: around(), digest });

  it.each([
    [
      'https://shop.example/?email=zq@acme.example',
      'https://shop.example/?email=grace@example.invalid',
    ],
    [
      'https://shop.example/?email=zq%40acme.example',
      'https://shop.example/?email=grace%40example.invalid',
    ],
    ['mailto:zq%40acme.example', 'mailto:grace%40example.invalid'],
    ['See https://net.example/in/astrid-lindqvist/', 'See https://net.example/in/Rory-Hale/'],
    ['https://net.example/?q=Astrid%20Lindqvist', 'https://net.example/?q=Rory%20Hale'],
  ])('replaces an address, and the full name of someone: %s', (text, written) => {
    expect(short(text)).toBe(written);
  });

  it('replaces the name one of its fields holds whole', () => {
    const known = [{ original: 'Zélie Quorvath', masked: 'Grace Ashfield', field: 'SuppliedName' }];
    expect(redactShortText('https://net.example/zelie.quorvath', { known, digest })).toBe(
      'https://net.example/Grace.Ashfield',
    );
  });

  it.each([
    'https://build@git.example/app.git',
    'https://build:zq@git.example/app.git',
    'https://net.example/astrid/2026',
    'https://net.example/in/quorvath',
    'https://shop.example/?order=0612345678&ref=a%2Fb%3D%3D',
    'https://org.example/lightning/r/Case/500000000000001AAA/view',
  ])('leaves any other to the byte: %s', (text) => {
    expect(short(text)).toBe(text);
  });
});

describe('redactText, what a rich text writes with an entity', () => {
  it.each([
    'zq&#64;acme.example',
    'zq&#x40;acme.example',
    'zq&#64acme.example',
    'zq&commat;acme&period;example',
    'zq&amp;#64;acme.example',
  ])('replaces the address: %s', (written) => {
    expect(redacted(`<p>Mail : ${written}</p>`)).toBe('<p>Mail : grace@example.invalid</p>');
  });

  it.each(['Z&eacute;lmirande', 'Z&#233;lmirande', 'Z&#xE9;lmirande', 'ZE&#769;LMIRANDE'])(
    'replaces the name: %s',
    (written) => {
      expect(redacted(`<p>${written} &amp; l&rsquo;&eacute;quipe</p>`)).toBe(
        '<p>Grace &amp; l&rsquo;&eacute;quipe</p>',
      );
    },
  );

  it.each([
    ...['&Tab;', '&NewLine;', '&#9;', '&#10;', '&#13;', '&emsp13;', '&hairsp;', '&ThickSpace;'],
    ...['&#8195;', '&#x2003;', '&MediumSpace;', '&NonBreakingSpace;', '&#x3000;'],
  ])('reads as a space the one a page shows: %s', (space) => {
    const said = redacted(`<p>vu Astrid${space}Lindqvist hier</p>`);
    expect(said).not.toMatch(/Astrid|Lindqvist/);
    expect(said).toMatch(/^<p>vu Rory.*Hale hier<\/p>$/);
  });

  it.each(['&lrm;', '&rlm;', '&zwnj;', '&shy;', '&#8203;', '&#x200E;'])(
    'reads a name on over a sign nobody sees: %s',
    (sign) => {
      expect(redacted(`<p>vu Quor${sign}vath hier</p>`)).toBe('<p>vu Ashfield hier</p>');
    },
  );

  it.each(['&bull;', '&verbar;', '&hellip;', '&horbar;', '&laquo;', '&sect;', '&trade;', '&rarr;'])(
    'reads a name beside a sign: %s',
    (sign) => {
      expect(redacted(`<p>${sign}Zélmirande Quorvath${sign}</p>`)).toBe(
        `<p>${sign}Grace Ashfield${sign}</p>`,
      );
    },
  );

  it('writes what takes its place as a page does, and only there', () => {
    const known = [{ original: 'Société Zélie', masked: 'Hale & Co', field: 'Company' }];
    const text = redactText('<b>Soci&eacute;t&eacute; Z&eacute;lie</b> &eacute;t&eacute;', {
      known,
      digest,
      machines: true,
    });
    expect(text).toBe('<b>Hale &amp; Co</b> &eacute;t&eacute;');
  });

  it('leaves to the byte what names no one', () => {
    const text =
      '<p title="Caf&eacute; &quot;Le Pi&ccedil;a&quot;">12&nbsp;500&nbsp;000&nbsp;&euro; &lt;b&gt; ' +
      '&copy; 2026 &mdash; O&#39;clock &amp;amp; &unknown; &#0; &#xD800; AT&T; a&b</p>';
    expect(redacted(text)).toBe(text);
  });
});

describe('redactText, what a payload pasted in a text escapes', () => {
  it('replaces what stands right after an escape, or is written with one', () => {
    const text = String.raw`{"from":"zq\u0040acme.example","by":"Z\u00e9lmirande Quorvath","body":"Hello,\nzq@acme.example,\nFR1420041010050500013M02606\n4111111111111111\n06 12 34 56 78"}`;
    for (const written of [redacted(text), redactShortText(text, { known: KNOWN, digest })]) {
      expect(written).toContain('"from":"grace@example.invalid","by":"Grace Ashfield"');
      expect(written).toContain(String.raw`Hello,\ngrace@example.invalid,\n`);
      expect(written).not.toMatch(/FR1420041010050500013M02606|4111111111111111|06 12 34 56 78/);
      expect(written).toMatch(/\}$/);
    }
  });

  it('writes the letters of what takes its place by their codes, where it did', () => {
    const known = [{ original: 'Zélmirande', masked: 'Hélène', field: 'FirstName' }];
    expect(
      redactText(String.raw`{"by":"Z\u00e9lmirande"}`, { known, digest, machines: true }),
    ).toBe(String.raw`{"by":"H\u00e9l\u00e8ne"}`);
  });

  it('leaves to the byte a payload that names no one', () => {
    const text = String.raw`{"path":"C:\\temp\\new","body":"Total:\t12\r\n\u00e9t\u00e9 \"ok\""}`;
    expect(redacted(text)).toBe(text);
  });
});

describe('a name beside a quote', () => {
  /** A text about no one, long and of one line, where the run copies Astrid Lindqvist and Shane O'Brien. */
  function ofAnother(text: string): string {
    const names = new RunNames();
    names.addPerson({ id: '003000000000009AAA', first: 'Astrid', last: 'Lindqvist' }, () => ({
      first: 'Rory',
      last: 'Hale',
    }));
    names.addPerson({ id: '003000000000008AAA', first: 'Shane', last: "O'Brien" }, () => ({
      first: 'Nora',
      last: 'Keller',
    }));
    const run = names.around({ Id: '500000000000001AAA' });
    const long = redactText(text, { names: run, digest, machines: true });
    expect(redactShortText(text, { names: run, digest })).toBe(long);
    return long;
  }

  const SIGNS = [
    "'",
    '\u2019',
    '\u2018',
    '&#39;',
    '&#x27;',
    '&apos;',
    '&#8217;',
    '&rsquo;',
    '&lsquo;',
  ];

  it.each(SIGNS)('is replaced after one that closes, however it is written: %s', (sign) => {
    for (const before of [`${sign}Facture 45${sign}`, `the clients${sign}`, `call me${sign}`]) {
      for (const [name, written] of [
        ['Astrid Lindqvist', 'Rory Hale'],
        ['LINDQVIST Astrid', 'Hale Rory'],
        ['Mme Lindqvist', 'Mme Hale'],
      ]) {
        expect(ofAnother(`${before} ${name} a rappel\u00e9`)).toBe(
          `${before} ${written} a rappel\u00e9`,
        );
      }
    }
  });

  it.each(SIGNS)('is replaced within one: %s', (sign) => {
    for (const [name, written] of [
      ['Astrid Lindqvist', 'Rory Hale'],
      ['M. Lindqvist', 'M. Hale'],
    ]) {
      expect(ofAnother(`${sign}${name}${sign} a dit`)).toBe(`${sign}${written}${sign} a dit`);
      expect(ofAnother(`Objet : ${sign}${name}${sign}`)).toBe(`Objet : ${sign}${written}${sign}`);
    }
    for (const at of ['', 'Vu : ']) {
      expect(ofAnother(`${at}${sign}<b>Dr</b> Lindqvist${sign}`)).toBe(
        `${at}${sign}<b>Dr</b> Hale${sign}`,
      );
      expect(ofAnother(`${at}${sign}<b>Dr Lindqvist</b>${sign}`)).toBe(
        `${at}${sign}<b>Dr Hale</b>${sign}`,
      );
    }
  });

  it('is replaced after a word French shortens, and whole where the apostrophe is its own', () => {
    expect(ofAnother("Appel d'Astrid Lindqvist")).toBe("Appel d'Rory Hale");
    expect(ofAnother("Shane O'Brien, Shane O' Brien, Shane O&#39;Brien")).toBe(
      'Nora Keller, Nora Keller, Nora Keller',
    );
  });

  it.each(["O'Astrid Lindqvist", "O' Astrid Lindqvist", 'O&#39; Astrid Lindqvist'])(
    'is another one after the first letter of a name: %s',
    (text) => {
      expect(ofAnother(text)).toBe(text);
    },
  );

  it.each(['\u201d', '&rdquo;', '\u201c', ' \u00bb', '&raquo;'])(
    'is replaced after a link in quotation marks: %s',
    (mark) => {
      const link = `voir \u201chttps://x.example/p${mark}`;
      expect(ofAnother(`${link}Astrid Lindqvist`)).toBe(`${link}Rory Hale`);
    },
  );

  it('is left by rules someone wrote where they left it', () => {
    const text = "'Facture 45' Astrid Lindqvist, 'M. Lindqvist' a dit";
    expect(redactText(text, { names: around(), digest })).toBe(text);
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
