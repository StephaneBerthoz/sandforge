import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { anonymizationWords, replayMaskingWords } from '../anonymizationWords.js';
import { changedWhys } from './envChangedWhy.js';
import { envSettingRefusal, everythingAskedOf } from './envEverything.js';
import { documentOf, readEnvFile, type EnvFileResolved } from './envFile.js';
import { applyLineOf, dryRunLineOf, notesOf } from './envKinds.js';
import { parseArgs } from '../sandforge-clone.js';
import { realDataRefusal, type EnvSourceRead } from './kinds/forge.js';

/*
 * The mode everything of an environment: asked by a resource, by the file or
 * by SANDFORGE_ANONYMIZATION, what it has each resource run, what the plan
 * says of it, and that a file which asks nothing runs what it ran.
 */

/** A file with each way an org's records are copied, as SandForge 1.94.1 takes it. */
const FILE = `
version: 1
name: qa
orgs:
  production: { alias: ACME-PROD }
masking:
  contacts:
    rules:
      - { fieldPattern: Contact.Email, ruleType: fake }
resources:
  pilot:
    kind: forge
    source: production
    record: { id: 001000000000001AAA }
    anonymize:
      rules: { name: hash }
      fields: [{ objectApiName: Contact, fieldNames: [LastName] }]
  catalogue:
    kind: forge
    source: production
    tables: [{ object: Product2 }]
    accept: { realData: true }
  whole:
    kind: forge
    source: production
    depth: all
    anonymize: { rules: {} }
  work:
    kind: replay
    checkpoint: { name: before }
    mask: true
  settings:
    kind: replay
    checkpoint: { id: ck-20261113-091500-k3m9 }
  staff:
    kind: mask
    rules: contacts
    object: Contact
`;

/** What SandForge 1.94.1 makes of it: the digest and the fingerprints its states and plans keep. */
const OF_1_94_1 = {
  digest: '089dc6a05128c2fe774155a0fadb5c0267cda59532904439880a38c8a8c62c75',
  pilot: '5b4d7f496191df5b55a414ff90823b6363e6cc0f423fc4a975ff506d179e5787',
  catalogue: 'd35cf7b0fdb9ac59225836cb7c645de03ad94d950dc30e9be4f63e4b0bfd4166',
  whole: '470820264ce8dfbbd7d588be23c0e4b3f668c8fc8dc52363068212c5c913c880',
  work: 'd6f46b342f9b0b153ff8514dc76d7b88fba5dd3a104cb0c57ccd23653cf4ae33',
  settings: '731f4f445614902111a41570cdea01c190e8e848bd4b3984c34b9316b01b3ecc',
  staff: 'b9460dca1771bf8c45e77dbd656b4485b67a87b57450c673160d9a8b88295793',
};

const EVERYTHING = { SANDFORGE_ANONYMIZATION: 'everything' };

/** What a plan reads of the source: a production org, and one that is not. */
const SANDBOX: EnvSourceRead = { organizationId: '00D000000000001AAA' };
const PRODUCTION: EnvSourceRead = { ...SANDBOX, production: true };

/** The file, or one with `text` changed, resolved as a plan reads it. */
function resolvedOf(
  env: NodeJS.ProcessEnv = {},
  text = FILE,
  source: EnvSourceRead = PRODUCTION,
  folder = '/nowhere/project',
): EnvFileResolved {
  const parsed = documentOf(text);
  if ('refusal' in parsed) throw new Error(parsed.refusal);
  const read = { checkpointId: 'ck-20261113-091500-k3m9', organizationId: '00D000000000002AAA' };
  const file = readEnvFile(parsed.document, folder, env, {
    now: new Date('2026-12-24T00:00:00.000Z'),
    sources: { pilot: source, catalogue: source, whole: source, accounts: source },
    checkpoints: { work: read, settings: read },
  });
  if ('refusals' in file) throw new Error(JSON.stringify(file.refusals));
  return file.resolved;
}

const resourceOf = (resolved: EnvFileResolved, name: string) => {
  const found = resolved.resources.find((resource) => resource.name === name);
  if (found === undefined) throw new Error(`no ${name}`);
  return found;
};
const fingerprintsOf = (resolved: EnvFileResolved) =>
  Object.fromEntries(resolved.resources.map(({ name, fingerprint }) => [name, fingerprint]));
const PLACE = { alias: 'TGT', store: '/tmp/store' };
const notesOfResource = (resolved: EnvFileResolved, name: string) =>
  notesOf(resourceOf(resolved, name), PLACE);
/** The one note of personal data of a resource. */
const personalData = (resolved: EnvFileResolved, name: string) =>
  notesOfResource(resolved, name).filter((note) => note.startsWith('personal data:'));

/** The file with `anonymize: { everything: true }` at its top. */
const WHOLE_FILE = FILE.replace('name: qa', 'name: qa\nanonymize: { everything: true }');

describe('a file that asks nothing', () => {
  it('has the digest and the fingerprints SandForge 1.94.1 gives it, the variable empty or standard', () => {
    for (const env of [
      {},
      { SANDFORGE_ANONYMIZATION: '' },
      { SANDFORGE_ANONYMIZATION: 'Standard' },
    ]) {
      const resolved = resolvedOf(env);
      expect({ digest: resolved.digest, ...fingerprintsOf(resolved) }).toEqual(OF_1_94_1);
      expect(resolved.resources.map((resource) => resource.everything)).toEqual(
        resolved.resources.map(() => undefined),
      );
    }
  });

  it('says nothing more in its plan: no mode of a replay, nor of a clone from an org that is not production', () => {
    const resolved = resolvedOf({}, FILE, SANDBOX);
    for (const name of ['pilot', 'catalogue', 'whole', 'work', 'settings']) {
      expect(notesOfResource(resolved, name)).toEqual([]);
    }
  });
});

describe('the mode everything asked of the whole environment', () => {
  it('has every forge and replay resource go in it, from the variable as from the file, and leaves a mask resource its rules', () => {
    const byVariable = resolvedOf(EVERYTHING);
    const byFile = resolvedOf({}, WHOLE_FILE);

    // The same run, whoever asks: from one to the other, nothing is replaced.
    expect(fingerprintsOf(byVariable)).toEqual(fingerprintsOf(byFile));
    expect(byVariable.digest).toBe(OF_1_94_1.digest);
    expect(byFile.digest).not.toBe(OF_1_94_1.digest);
    const { staff, ...copied } = fingerprintsOf(byFile);
    expect(staff).toBe(OF_1_94_1.staff);
    for (const [name, fingerprint] of Object.entries(copied)) {
      expect(fingerprint, name).not.toBe(OF_1_94_1[name as keyof typeof OF_1_94_1]);
    }

    for (const resolved of [byVariable, byFile]) {
      // Its method kept, its list of fields set aside: it left the others as read.
      expect(resourceOf(resolved, 'pilot').run).toMatchObject({
        template: {
          config: { anonymizePII: true, anonymizationMode: 'everything' },
          anonymization: { rules: { name: 'hash' } },
        },
      });
      expect(resourceOf(resolved, 'pilot').run).not.toHaveProperty('template.anonymization.fields');
      // Accepted as read in the file: anonymized all the same.
      expect(resourceOf(resolved, 'catalogue').run).toMatchObject({
        template: { config: { anonymizePII: true, anonymizationMode: 'everything' } },
      });
      expect(resourceOf(resolved, 'whole').run).toMatchObject({
        wholeOrg: { anonymize: true, everything: true },
      });
    }
  });

  it('gives each line the flag its command takes, and none that asks for less', () => {
    const resolved = resolvedOf(EVERYTHING);
    const context = {
      target: 'TGT',
      templateFile: '/tmp/template.json',
      checkpointStore: '/tmp/checkpoints',
    };
    const lineOf = (name: string) =>
      dryRunLineOf(resourceOf(resolved, name), context as never).args.join(' ');

    for (const name of ['pilot', 'catalogue']) {
      // The template the line names carries the mode, which --anonymize goes with.
      expect(lineOf(name)).toMatch(/ --anonymize( |$)/);
    }
    for (const name of ['whole', 'work', 'settings']) {
      expect(lineOf(name)).toMatch(/ --anonymize-everything( |$)/);
      expect(lineOf(name)).not.toMatch(/ --(anonymize|mask|no-anonymize)( |$)/);
    }
    for (const name of ['pilot', 'catalogue', 'whole']) {
      expect(lineOf(name)).not.toContain('--no-anonymize');
    }
  });

  it('says in the plan the mode of each, who asks it, what stays, and what of the file it goes past', () => {
    for (const [resolved, who] of [
      [resolvedOf(EVERYTHING), 'SANDFORGE_ANONYMIZATION=everything asks'],
      [resolvedOf({}, WHOLE_FILE), 'the file’s anonymize: { everything: true } asks'],
    ] as const) {
      const words = anonymizationWords('everything');
      expect(personalData(resolved, 'whole')).toEqual([
        `personal data: in the mode everything, as ${who}. ${words}`,
      ]);
      expect(personalData(resolved, 'catalogue')).toEqual([
        `personal data: in the mode everything, as ${who}. Its accept: { realData: true } has ` +
          `nothing copied as read. ${words}`,
      ]);
      expect(personalData(resolved, 'pilot')).toEqual([
        `personal data: in the mode everything, as ${who}. The fields its anonymize names are ` +
          `no longer the only ones replaced. ${words}`,
      ]);
      for (const name of ['work', 'settings']) {
        expect(notesOfResource(resolved, name)).toEqual([
          `personal data: masked in the mode everything, as ${who}. ${replayMaskingWords('everything')}`,
        ]);
      }
      expect(notesOfResource(resolved, 'staff').at(-1)).toBe(
        `it masks with the rules it names: the mode everything, which ${who}, reaches the forge ` +
          'and replay resources alone',
      );
    }
  });

  it('says it of a clone from an org that is no production, where nothing was said', () => {
    const resolved = resolvedOf(EVERYTHING, FILE, SANDBOX);
    expect(notesOfResource(resolved, 'whole')).toEqual([
      expect.stringContaining('personal data: in the mode everything, as SANDFORGE_ANONYMIZATION'),
    ]);
  });
});

describe('the mode everything asked of one resource', () => {
  const ONE = FILE.replace(
    'depth: all\n    anonymize: { rules: {} }',
    'depth: all\n    anonymize: { everything: true }',
  );

  it('changes that one alone, and the plan says the mode of the others too', () => {
    const resolved = resolvedOf({}, ONE);

    const now = fingerprintsOf(resolved);
    expect(now['whole']).not.toBe(OF_1_94_1.whole);
    expect({ ...now, whole: OF_1_94_1.whole, digest: OF_1_94_1.digest }).toEqual(OF_1_94_1);
    expect(personalData(resolved, 'whole')).toEqual([
      'personal data: in the mode everything, as its anonymize: { everything: true } asks. ' +
        anonymizationWords('everything'),
    ]);
    expect(personalData(resolved, 'pilot')).toEqual([
      'personal data: in the mode standard; on Contact, only the fields named under fields are ' +
        'replaced. ' +
        anonymizationWords('standard', 'anonymize: { everything: true }'),
    ]);
    expect(personalData(resolved, 'catalogue')).toEqual([
      'personal data: copied as the source holds it, as this resource does not anonymize; ' +
        'anonymize: { everything: true } replaces most of it',
    ]);
    expect(personalData(resolved, 'work')).toEqual([
      'personal data: masked in the mode standard. ' +
        replayMaskingWords('standard', 'mask: { everything: true }'),
    ]);
    expect(personalData(resolved, 'settings')).toEqual([
      'personal data: written as the checkpoint holds it, as this resource does not mask; ' +
        'mask: { everything: true } replaces most of it',
    ]);
    // A mask resource is asked nothing by another's key.
    expect(notesOfResource(resolved, 'staff')).toEqual(notesOfResource(resolvedOf(), 'staff'));
  });

  it('of a clone of a record or tables, and of a replay, by the key where each says how it anonymizes', () => {
    const resolved = resolvedOf(
      {},
      FILE.replace('accept: { realData: true }', 'anonymize: { everything: true }').replace(
        'mask: true',
        'mask: { everything: true }',
      ),
    );

    expect(resourceOf(resolved, 'catalogue').run).toMatchObject({
      template: {
        config: { anonymizePII: true, anonymizationMode: 'everything' },
        anonymization: { rules: {} },
      },
    });
    expect(personalData(resolved, 'work')).toEqual([
      'personal data: masked in the mode everything, as its mask: { everything: true } asks. ' +
        replayMaskingWords('everything'),
    ]);
    // The same run as the file, or the variable, would have it make.
    const byFile = fingerprintsOf(resolvedOf({}, WHOLE_FILE));
    expect(resourceOf(resolved, 'catalogue').fingerprint).toBe(byFile['catalogue']);
    expect(resourceOf(resolved, 'work').fingerprint).toBe(byFile['work']);
  });
});

describe('a template that lists fields, from a production org', () => {
  /** A resource of its own that asks everything, in a file where the one of the template asks nothing. */
  const ELSEWHERE = `  other:
    kind: forge
    source: production
    tables: [{ object: Product2 }]
    anonymize: { everything: true }
`;
  const file = (id: string, more = '') => `
version: 1
name: qa
orgs:
  production: { alias: ACME-PROD }
resources:
  accounts:
    kind: forge
    source: production
    record: { id: 001000000000001AAA }
    template: { file: templates.json, id: ${id} }
${more}`;
  const byFile = (text: string) =>
    text.replace('name: qa', 'name: qa\nanonymize: { everything: true }');
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'sandforge-env-everything-'));
    const entry = (id: string, mode: object) => ({
      id,
      name: id,
      description: '',
      config: { depth: 'direct', anonymizePII: true, skipEmpty: true, batchSize: 'auto', ...mode },
      anonymization: { rules: {}, fields: [{ objectApiName: 'Contact', fieldNames: ['Email'] }] },
      objectCount: 1,
      recordCount: 1,
      createdAt: '2026-12-01T08:00:00.000Z',
      lastUsedAt: '2026-12-01T08:00:00.000Z',
    });
    const entries = [
      { ...entry('of-standard', {}) },
      { ...entry('of-everything', { anonymizationMode: 'everything' }) },
      { ...entry('switched-off', { anonymizationMode: 'everything', anonymizePII: false }) },
    ].map(({ config, ...rest }) => ({ ...rest, config: { inputMode: 'record', ...config } }));
    writeFileSync(join(folder, 'templates.json'), JSON.stringify(entries));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it.each([
    ['everything', 'the template', 'of-everything', {}, (text: string) => text],
    ['everything', 'the template, beside one asked it', 'of-everything', {}, undefined],
    ['everything', 'the file', 'of-everything', {}, byFile],
    ['everything', 'the file', 'of-standard', {}, byFile],
    ['everything', 'the variable', 'of-everything', EVERYTHING, (text: string) => text],
    ['everything', 'the variable', 'of-standard', EVERYTHING, (text: string) => text],
    ['standard', 'nothing', 'of-standard', {}, (text: string) => text],
    ['standard', 'nothing, beside one asked it', 'of-standard', {}, undefined],
  ])(
    'goes in the mode %s where %s asks it of the template %s, and its refusal and notes say so',
    (mode, _asker, id, env, change) => {
      const resolved = resolvedOf(
        env,
        change ? change(file(id)) : file(id, ELSEWHERE),
        PRODUCTION,
        folder,
      );
      const resource = resourceOf(resolved, 'accounts');
      if (resource.kind !== 'forge') throw new Error('not a forge resource');
      // What the clone makes of the resource's own line, the template beside it.
      const templateFile = join(folder, 'accounts.json');
      writeFileSync(templateFile, JSON.stringify(resource.run.template));
      const line = dryRunLineOf(resource, { target: 'TGT', templateFile } as never).args;
      const args = parseArgs(['node', 'sandforge-clone.ts', ...line], env);
      expect(args.anonymizationMode).toBe(mode);
      expect(args.anonymizeFields === undefined).toBe(mode === 'everything');

      const refusal = realDataRefusal(resource.run, 'the production org (ACME-PROD)', {
        id: '00D000000000001AAA',
        sandbox: false,
        edition: 'Enterprise Edition',
      });
      const notes = notesOfResource(resolved, 'accounts').join('\n');
      if (mode === 'everything') {
        expect(refusal).toBeUndefined();
        expect(notes).toContain(
          'what it clones is anonymized, each category by its default method',
        );
        expect(notes).toContain(anonymizationWords('everything'));
        expect(notes).not.toMatch(/only the fields named|written as read, as the file/);
      } else {
        expect(refusal).toContain(
          'the template of-standard of templates.json names the fields it anonymizes on Contact ' +
            '(fields): any other personal field of it would be written as read',
        );
        expect(notes).toContain('any other personal field of it is written as read');
      }
    },
  );

  it('is still refused where the template names the mode everything and does not anonymize', () => {
    const resource = resourceOf(
      resolvedOf({}, file('switched-off'), PRODUCTION, folder),
      'accounts',
    );
    if (resource.kind !== 'forge') throw new Error('not a forge resource');

    expect(
      realDataRefusal(resource.run, 'the production org (ACME-PROD)', {
        id: '00D000000000001AAA',
        sandbox: false,
      }),
    ).toContain('the resource says neither to anonymize it nor that it may be written as read');
  });

  it('says nothing of a list the file went past where the template set it aside already', () => {
    const said = (id: string) =>
      personalData(resolvedOf({}, byFile(file(id)), PRODUCTION, folder), 'accounts');

    expect(said('of-standard').join()).toContain(
      'The fields the template of-standard of templates.json names are no longer the only ones replaced.',
    );
    expect(said('of-everything').join()).not.toContain('no longer the only ones');
  });
});

describe('a mode changed since a resource was applied', () => {
  const whysOf = (now: EnvFileResolved, name: string, applied: EnvFileResolved) =>
    changedWhys(resourceOf(now, name), resourceOf(applied, name).fingerprint, {});

  it('is said as such, with who asks everything now', () => {
    const now = resolvedOf(EVERYTHING);
    const before = resolvedOf();

    expect(whysOf(now, 'whole', before)).toEqual([
      'it was applied in the mode standard, and goes in the mode everything now, as ' +
        'SANDFORGE_ANONYMIZATION=everything asks',
    ]);
    expect(whysOf(now, 'pilot', before)).toEqual([
      expect.stringContaining(
        'it was applied in the mode standard, and goes in the mode everything',
      ),
    ]);
    for (const name of ['catalogue', 'settings']) {
      expect(whysOf(now, name, before)).toEqual([
        'it was applied with personal data written as read, and goes in the mode everything ' +
          'now, as SANDFORGE_ANONYMIZATION=everything asks',
      ]);
    }
    expect(whysOf(resolvedOf({}, WHOLE_FILE), 'work', before)).toEqual([
      'it was applied in the mode standard, and goes in the mode everything now, as the file’s ' +
        'anonymize: { everything: true } asks',
    ]);
  });

  it('is said the other way, with how to keep everything, once nothing asks it any more', () => {
    for (const [name, key] of [
      ['whole', 'anonymize: { everything: true }'],
      ['catalogue', 'anonymize: { everything: true }'],
      ['work', 'mask: { everything: true }'],
    ] as const) {
      expect(whysOf(resolvedOf(), name, resolvedOf(EVERYTHING))).toEqual([
        'it was applied in the mode everything, which nothing asks of it now: set ' +
          `SANDFORGE_ANONYMIZATION=everything again, or give it ${key}, to keep it so`,
      ]);
    }
  });

  it('is nothing when the file asks what the variable asked', () => {
    for (const name of ['pilot', 'catalogue', 'whole', 'work', 'settings', 'staff']) {
      expect(whysOf(resolvedOf({}, WHOLE_FILE), name, resolvedOf(EVERYTHING))).toEqual([]);
    }
  });
});

describe('the variable in an environment', () => {
  it('is refused with a value it does not take, naming the two it does and the file’s key', () => {
    for (const value of ['all', 'true', '1']) {
      expect(envSettingRefusal({ SANDFORGE_ANONYMIZATION: value })).toBe(
        `SANDFORGE_ANONYMIZATION is "${value}": everything has every forge and replay resource ` +
          'go as with anonymize: { everything: true } in the file, standard or leaving it out ' +
          'has each go as the file says. No org was reached.',
      );
    }
    for (const value of [undefined, '', 'standard', ' Everything ']) {
      expect(envSettingRefusal({ SANDFORGE_ANONYMIZATION: value })).toBeUndefined();
    }
  });

  it('asks nothing of a verb that goes with a value it does not take: those copy no record', () => {
    const { checked } = resolvedOf();
    expect(everythingAskedOf(checked.file, { SANDFORGE_ANONYMIZATION: 'all' })('whole')).toBe(
      undefined,
    );
  });

  it('is the resource’s own asking first, then the file’s, then the variable’s', () => {
    const { checked } = resolvedOf(
      {},
      WHOLE_FILE.replace('mask: true', 'mask: { everything: true }'),
    );
    const asked = everythingAskedOf(checked.file, EVERYTHING);
    expect([asked('work'), asked('settings')]).toEqual(['resource', 'file']);
  });
});

describe('a run held to its dry run', () => {
  it('is given the same flags as its dry run', () => {
    const resolved = resolvedOf(EVERYTHING);
    const line = applyLineOf(resourceOf(resolved, 'work'), {
      target: 'TGT',
      checkpointStore: '/tmp/checkpoints',
      maxTotal: 3,
    } as never).args;
    expect(line).toContain('--anonymize-everything');
    expect(line).not.toContain('--mask');
  });
});
