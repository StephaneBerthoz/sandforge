import { describe, expect, it } from 'vitest';
import { isAWordOfNobody, isNamedByTheirAddress } from './senderNames.js';

const named = (name: string, address: unknown): boolean => {
  const [first, last] = name.split(' / ').map((part) => part.split(' '));
  return isNamedByTheirAddress(first, last, address);
};

describe('isNamedByTheirAddress', () => {
  it.each([
    ['zoe / bell', 'zoe.bell@acme.example'],
    ['zoe / bell', 'Bell_Zoe@acme.example'],
    ['zoe / bell', 'ZOÉ.BELL@acme.example'],
    ['zoe / bell', 'zoebell@acme.example'],
    ['zoe / bell', 'bellzoe42@acme.example'],
    ['zoe / bell', 'zoe.bell2+news@acme.example'],
    ['jean pierre / martin', 'jean-pierre.martin@acme.example'],
    ['jean pierre / martin', 'jeanpierre.martin@acme.example'],
    ['anna / van der berg', 'anna.vanderberg@acme.example'],
    // Words of any sentence, and someone's name.
    ['rose / waters', 'rose.waters@acme.example'],
  ])('is their name where the address says both of its parts: %s, %s', (name, address) => {
    expect(named(name, address)).toBe(true);
  });

  it.each([
    // One part alone, or an initial.
    ['zoe / bell', 'zbell@acme.example'],
    ['zoe / bell', 'zoe@acme.example'],
    ['zoe / bell', 'bell.family@acme.example'],
    ['j / bell', 'j.bell@acme.example'],
    ['li / an', 'lianne.smith@acme.example'],
    // Someone else's.
    ['zoe / bell', 'rose.martin@acme.example'],
    // A tool.
    ['microsoft / teams', 'noreply@teams.example'],
    ['microsoft / teams', 'microsoft.teams@tools.example'],
    ['azure / devops', 'azuredevops@tools.example'],
    ['power / bi', 'no-reply-powerbi@tools.example'],
    // A shared box.
    ['help / desk', 'help.desk@acme.example'],
    ['accounts / payable', 'accounts.payable@acme.example'],
    ['front / desk', 'frontdesk@acme.example'],
    ['service / client', 'service.client@acme.example'],
    ['buchhaltung / nord', 'buchhaltung.nord@acme.example'],
    ['zoe / bell', 'zoe.bell.support@acme.example'],
    // An office named after its company.
    ['acme / paris', 'acme.paris@acme.example'],
    ['zoe / bell', 'zoe.bell@zoebell.example'],
    // No address.
    ['zoe / bell', 'zoe.bell'],
    ['zoe / bell', 'Zoe Bell <zoe.bell@acme.example>'],
    ['zoe / bell', ''],
    ['zoe / bell', null],
    ['zoe / bell', undefined],
  ])('is not, where it does not or a box or a tool is called so: %s, %s', (name, address) => {
    expect(named(name, address)).toBe(false);
  });
});

describe('isAWordOfNobody', () => {
  it('knows what a box, a service or a tool is called by', () => {
    for (const word of ['support', 'teams', 'microsoft', 'vertrieb', 'atencion']) {
      expect(isAWordOfNobody(word), word).toBe(true);
    }
    for (const word of ['lindqvist', 'zoe', 'young']) expect(isAWordOfNobody(word)).toBe(false);
  });
});
