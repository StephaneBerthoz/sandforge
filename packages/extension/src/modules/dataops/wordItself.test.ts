import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import { folded } from './firstNameAlone.js';
import { saysItself, type SaysItself } from './wordItself.js';

/** What the word between the signs says of itself: "Colour: ‹White›". */
function said(marked: string, acts = false, mayAct = acts): SaysItself {
  const start = marked.indexOf('‹');
  const end = marked.indexOf('›') - 1;
  const text = marked.replace(/[‹›]/g, '');
  return saysItself({ text, start, end, word: folded(text.slice(start, end)), acts, mayAct });
}

describe('saysItself', () => {
  it.each([
    // A label, a value, an amount.
    'Colour: ‹White›',
    '{"color": "‹White›"}',
    'Couleur : ‹Blanc›',
    'Status: ‹Green›',
    'Object: ‹Case›',
    '‹White›: 45 EUR',
    '‹Price› | 45 EUR',
    '‹Total› 12 500 EUR',
    '‹Price›: 45',
    '‹White›: true',
    '{"‹White›": null}',
    'Colour: ‹White› cotton',
    // A date.
    'Sent: ‹Monday›, May 4, 2026 9:00 AM',
    'Gesendet: ‹Freitag›, 4. Mai 2026 09:00',
    'Open ‹Monday› to Friday',
    'Montag bis ‹Freitag›',
    'On ‹Monday›, we call',
    '‹Monday› morning',
    'Closed ‹Monday›',
    '4 ‹May›, 2026',
    // A program.
    'SELECT Id FROM ‹Case›',
    'SELECT Id, Subject FROM ‹Case› WHERE Id = 1',
    'the ‹Case›__c object',
    'List<‹Case›> cases',
    '{!‹Case›.Id}',
    '‹Case›.Subject is empty',
    // The phrases of any text.
    'List ‹Price›',
    '‹Price› List',
    'Grand ‹Total›',
    '‹Total› due on Monday',
    'Thank ‹You›',
    'If ‹You› are late',
    '‹Next› step: call',
    'PO ‹Box› 123',
    '‹Free› shipping',
    'Feel ‹Free› to call',
    'New ‹Case›',
    '‹Case› Number',
    'Support ‹Case› 0012',
    'Landing ‹Page›',
    '‹Page› not found',
    '‹Page› does not load',
    '‹Case› no. 4417',
    'Unpaid ‹Bill›',
    '‹Bill› to: Acme',
  ])('reads the word itself: %s', (marked) => expect(said(marked)).toBe('word'));

  it.each([
    'a ‹White› shirt',
    'in ‹White›',
    'Black and ‹White› print',
    'two shirts, Black/‹White›',
    '‹White› paint',
    'our ‹Price› is too high',
    'the ‹White› one',
    '‹Long› call yesterday',
    '‹Short› notice',
    // An answer after a name, as a call is written down.
    '‹White›: yes',
    '‹White› : oui, il confirme',
    '‹White›: no, she refuses',
    '‹Price›: yes, he agrees',
    // What is said of someone as well.
    'Status: ‹White› is ill',
    'Status: ‹White› to call back',
    '‹Page› views the invoice',
    '‹Price› books a room',
    'as per ‹Price›',
  ])('reads the word, and maybe someone all the same: %s', (marked) =>
    expect(said(marked)).toBe('either'),
  );

  it.each([
    'Regards,\n‹White›',
    'seen with ‹White›',
    'Owner: ‹Green›',
    'the ‹White› account',
    "the ‹White›'s house",
    '‹White› 06 12 34 56 78',
    '‹White›: +33 6 12 34 56 78',
    'ask ‹Case› about it',
    'from ‹Case› to Astrid',
    'ask ‹Price› about it',
    'Dear ‹You›,',
    'Llamar a ‹Blanco› mañana',
    'Hablar a ‹Long› mañana',
    'waiting for ‹Long›',
    'Devis ‹Total› 2027',
    'order of ‹Next›',
    'meeting at ‹Box›',
    '@‹White› please call',
    'Dupont/‹Case›',
    // Said of someone as often as of the thing.
    '‹Case› has been ill',
    '‹Case› is open to a refund',
    '‹Case› no longer answers',
    '‹Case› created a ticket',
    '‹Page› is down with flu',
    '‹Page› not available',
    '‹Page› does not answer',
    '‹Bill› to call back',
    'offer ‹Price› a refund',
    'call back ‹Page›',
    'help ‹Page› with the order',
    'please phone ‹Case›',
    'pay ‹Bill› back',
  ])('tells nothing where the word may be the name: %s', (marked) =>
    expect(said(marked)).toBeUndefined(),
  );

  it('reads a phrase before what someone does as whoever does it, but for a "you"', () => {
    expect(said('new ‹Case› called', true)).toBeUndefined();
    expect(said('‹Next› called', true)).toBeUndefined();
    expect(said('if ‹You› wrote', true)).toBe('word');
  });

  it('reads whoever does something after a label, and who may, as no label tells', () => {
    expect(said('Status: ‹White› called', true)).toBeUndefined();
    expect(said('Object: ‹Case› called', true)).toBeUndefined();
    // "White refused", a sentence of someone or a thing that was.
    expect(said('Status: ‹White› refused', false, true)).toBe('either');
    expect(said('Status: ‹White›')).toBe('word');
  });

  it('costs a text of a line and one of any length the same', () => {
    const long = `${'White, '.repeat(20_000)}Colour: `;
    const text = `${long}White`;
    const start = long.length;
    const spent = cpuTimer();
    for (let at = 0; at < 2_000; at++) {
      expect(saysItself({ text, start, end: text.length, word: 'white' })).toBe('word');
    }
    expect(spent()).toBeLessThan(4_000);
  });
});
