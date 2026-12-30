import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MaskingTemplateGaps } from '@sandforge/shared';

import { anonymizationTemplateSavePayloadSchema } from '../src/bridge/validatePayload.js';
import { ANONYMIZATION_TEMPLATES } from '../src/bridge/templates/anonymizationTemplates.js';
import { AnonymizationTemplateStore } from '../src/modules/dataops/AnonymizationTemplateStore.js';
import { readTemplateFile } from '../src/modules/dataops/maskingTemplateImport.js';
import { fileConfigStore } from './fileConfigStore.js';
import {
  gapLines,
  gapsWhole,
  parseTemplatesArgs,
  runTemplates,
  type TemplatesIo,
} from './dataopsTemplates.js';
import { typedWord } from './invocation.js';

/** What a command wrote, and where. */
function capture(): TemplatesIo & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  };
}

/** Thrown in place of `process.exit` by the line's refusals. */
function refuse(message: string): never {
  throw new Error(message);
}

describe('parseTemplatesArgs', () => {
  it('reads the store, the template to export, the file and --json', () => {
    expect(
      parseTemplatesArgs(
        [
          'templates',
          '--store',
          '/s',
          '--export',
          'tpl-gdpr-standard',
          '--out',
          'g.json',
          '--json',
        ],
        refuse,
      ),
    ).toEqual({ storeDir: '/s', exportId: 'tpl-gdpr-standard', out: 'g.json', json: true });
  });

  it('refuses --out without --export, and a word it does not read', () => {
    expect(() => parseTemplatesArgs(['templates', '--out', 'g.json'], refuse)).toThrow(
      /--out goes with --export/,
    );
    expect(() => parseTemplatesArgs(['templates', '--org', 'DEV'], refuse)).toThrow(
      /not a flag this command reads/,
    );
  });
});

describe('runTemplates', () => {
  let store: string;

  beforeEach(() => {
    store = mkdtempSync(join(tmpdir(), 'sf-templates-'));
  });

  afterEach(() => {
    rmSync(store, { recursive: true, force: true });
  });

  /** A template saved in the store, as a run of --rules saves one. */
  function saveOne(): string {
    return new AnonymizationTemplateStore(fileConfigStore(join(store, 'snapshots.json'))).create(
      'Contacts, hashed',
      [{ fieldPattern: 'Contact.Email', ruleType: 'hash' }],
    ).id;
  }

  it('lists the templates that ship, then those saved in the store', () => {
    const saved = saveOne();
    const io = capture();

    expect(runTemplates({ storeDir: store, json: false }, io)).toBe(0);

    const text = io.out.join('');
    const ids = [...ANONYMIZATION_TEMPLATES.map((t) => t.id), 'tpl-auto-personal', saved];
    const at = ids.map((id) => text.indexOf(id));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(text).toContain('GDPR Standard');
    expect(text).toMatch(/Contacts, hashed .*1 rule on Contact.*saved/);
    expect(text).toMatch(/tpl-auto-personal .*rules read from the org at the run/);
  });

  it('lists them as JSON, each with its rules as a file holds them', () => {
    saveOne();
    const io = capture();

    runTemplates({ storeDir: store, json: true }, io);

    const listed = JSON.parse(io.out.join('')) as {
      tool: string;
      command: string;
      templates: Array<{ id: string; saved: boolean; rules: unknown[] }>;
    };
    expect(listed).toMatchObject({ tool: 'sandforge-dataops', command: 'templates' });
    expect(listed.templates.map((t) => t.saved)).toEqual([
      ...ANONYMIZATION_TEMPLATES.map(() => false),
      false,
      true,
    ]);
    expect(listed.templates[0]?.rules).toHaveLength(ANONYMIZATION_TEMPLATES[0].rules.length);
  });

  it('lists the templates that ship from a store that does not exist yet, and creates nothing', () => {
    const io = capture();
    const missing = join(store, 'not-yet');

    expect(runTemplates({ storeDir: missing, json: false }, io)).toBe(0);
    expect(io.out.join('')).toContain('tpl-gdpr-standard');
    expect(() => readFileSync(join(missing, 'snapshots.json'))).toThrow();
  });

  it('exports a template to a file --rules reads as it is, the rules the same and no salt', () => {
    // A space in its name: the line to type takes it as one word.
    const file = join(store, 'ccpa rules.json');
    const io = capture();

    expect(
      runTemplates(
        { storeDir: store, exportId: 'tpl-ccpa-california', out: file, json: false },
        io,
      ),
    ).toBe(0);

    const text = readFileSync(file, 'utf8');
    expect(text).not.toMatch(/salt/i);
    const parsed = anonymizationTemplateSavePayloadSchema.safeParse(JSON.parse(text));
    expect(parsed.success).toBe(true);
    const ccpa = ANONYMIZATION_TEMPLATES.find((t) => t.id === 'tpl-ccpa-california')!;
    expect(parsed.data?.rules).toEqual(
      ccpa.rules.map((rule) => ({ fieldPattern: rule.fieldPattern, ruleType: rule.ruleType })),
    );
    // And the panel's import reads it back to the same rules.
    const read = readTemplateFile(text, 'ccpa rules.json');
    expect(read.ok && read.template.rules).toEqual(parsed.data?.rules);
    expect(io.out.join('')).toContain(`--rules ${typedWord(file)}\n`);
  });

  it('writes the file on stdout without --out', () => {
    const io = capture();

    runTemplates({ storeDir: store, exportId: 'tpl-sandbox-scrub', json: false }, io);

    const file = JSON.parse(io.out.join('')) as { name: string; rules: unknown[] };
    expect(file.name).toBe('Sandbox Data Scrub');
    expect(file.rules).toContainEqual({
      fieldPattern: 'Account.Website',
      ruleType: 'constant',
      config: { constantValue: 'https://example.com' },
    });
  });

  it('says what it exported as JSON with --json and --out', () => {
    const file = join(store, 'mine.json');
    const saved = saveOne();
    const io = capture();

    runTemplates({ storeDir: store, exportId: saved, out: file, json: true }, io);

    expect(JSON.parse(io.out.join(''))).toEqual({
      tool: 'sandforge-dataops',
      command: 'templates',
      exported: { id: saved, name: 'Contacts, hashed', rules: 1, file },
    });
  });

  it('refuses to write the automatic template, whose rules are an org’s, exit 1', () => {
    const io = capture();
    const file = join(store, 'auto.json');

    expect(
      runTemplates({ storeDir: store, exportId: 'tpl-auto-personal', out: file, json: false }, io),
    ).toBe(1);
    expect(io.err.join('')).toContain('no rules of its own');
    expect(() => readFileSync(file)).toThrow();
  });

  it('refuses a template it does not hold, naming those it does, exit 1', () => {
    const io = capture();

    expect(runTemplates({ storeDir: store, exportId: 'tpl-gone', json: false }, io)).toBe(1);
    expect(io.err.join('')).toMatch(/No template "tpl-gone".*tpl-gdpr-standard/);
  });

  it('says a file it cannot write, exit 1', () => {
    const io = capture();
    writeFileSync(join(store, 'a-file'), '');

    expect(
      runTemplates(
        {
          storeDir: store,
          exportId: 'tpl-gdpr-standard',
          out: join(store, 'a-file', 'x.json'),
          json: false,
        },
        io,
      ),
    ).toBe(1);
    expect(io.err.join('')).toMatch(/could not be written/);
  });
});

describe('gapLines', () => {
  const gaps: MaskingTemplateGaps = {
    orgId: 'DEV',
    templateId: 'tpl-gdpr-standard',
    scannedAt: '2026-12-02T10:00:00.000Z',
    sampleSize: 200,
    requests: 7,
    notRead: ['Object10__c'],
    proposed: [{ fieldPattern: 'Contact.MobilePhone', ruleType: 'fake' }],
    objects: [
      {
        status: 'scanned',
        objectApiName: 'Contact',
        label: 'Contact',
        sampled: 12,
        personal: 9,
        hiddenClassified: [
          {
            fieldApiName: 'Reference__c',
            orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
          },
        ],
        uncovered: [
          {
            fieldApiName: 'MobilePhone',
            label: 'Mobile',
            classification: 'PII',
            detectedBy: 'type',
            pattern: 'phone_type',
            filled: 4,
            suggestedRule: { ruleType: 'fake' },
          },
          {
            fieldApiName: 'Email_Copy__c',
            label: 'Email copy',
            classification: 'PII',
            detectedBy: 'type',
            pattern: 'email_type',
            filled: 0,
          },
        ],
      },
      {
        status: 'scanned',
        objectApiName: 'Lead',
        label: 'Lead',
        sampled: 3,
        personal: 5,
        uncovered: [],
        classificationError: 'INSUFFICIENT_ACCESS: View Setup and Configuration is required',
      },
      { status: 'failed', objectApiName: 'Account', message: 'The org refused the describe.' },
    ],
  };

  it('names each field the template leaves, with the rule a copy gives it or why none', () => {
    const lines = gapLines(gaps, 'tpl-gdpr-standard');

    // Its first line says for which object it is not whole.
    expect(lines[0]).toBe(
      '  this list is not whole for Lead (INSUFFICIENT_ACCESS: View Setup and Configuration is ' +
        'required): a field that only the org classifies as personal, in Setup, is not in it. ' +
        'Give the user SandForge connects as the permission View Setup and Configuration, then ' +
        'read it again',
    );
    expect(lines[1]).toBe(
      '  personal fields no rule of the template masks (the inventory read the last 200 records ' +
        'of each object, 7 requests):',
    );
    expect(lines).toContain('    Contact.MobilePhone: fake (4 of 12 records sampled hold a value)');
    expect(lines).toContain(
      '    Contact.Reference__c: classified by the org (GDPR), hidden from you: a rule cannot mask ' +
        'it until you can read and edit it',
    );
    expect(lines).toContain(
      '    Contact.Email_Copy__c: no rule, a run cannot write it (0 of 12 records sampled hold a value)',
    );
    expect(lines).toContain('    Lead: none of its 5 personal fields');
    expect(lines).toContain('    Account: not read: The org refused the describe.');
    expect(lines).toContain('    Object10__c: not read, past the 10 objects one read takes');
    expect(lines.at(-1)).toContain('templates --export tpl-gdpr-standard --out <file>');
    expect(lines.at(-1)).toContain('--rules <file>');
  });

  it('sends the rules of a rules file back to that file, never to a template the store does not hold', () => {
    const lines = gapLines(gaps, 'tpl-rules-file', {
      path: '/work/emails only.json',
      savedAs: 'Emails only',
    });

    const hint = lines.at(-1) ?? '';
    expect(hint).not.toContain('templates --export');
    expect(hint).not.toContain('tpl-rules-file');
    expect(hint).toBe(
      `  to mask them too, add these rules to ${typedWord('/work/emails only.json')} and run with --rules ` +
        `${typedWord('/work/emails only.json')}: a run saves them in the store as template "Emails only"`,
    );
  });

  it('says no template name for a rules file a run saves under none', () => {
    expect(gapLines(gaps, 'tpl-saved-1', { path: 'rules.json' }).at(-1)).toBe(
      '  to mask them too, add these rules to rules.json and run with --rules rules.json',
    );
  });

  it('sends those of an environment to the rules of its set, in its own file', () => {
    const file = '/work/qa sandbox/sandforge.yaml';

    expect(gapLines(gaps, 'tpl-rules-file', { environment: file, set: 'passport' }).at(-1)).toBe(
      `  to mask them too, add these rules to masking.passport.rules in ${typedWord(file)}`,
    );
    // Its resource masks with a template that ships: a set of the file's takes its place.
    const ships = gapLines(gaps, 'tpl-gdpr-standard', { environment: file }).at(-1);
    expect(ships).toMatch(/templates --export tpl-gdpr-standard prints/);
    expect(ships).toContain(`under masking: in ${typedWord(file)}`);
    expect(ships).not.toContain('--rules');
  });

  it('says in one line a template that leaves nothing, the org’s classification read', () => {
    const covered: MaskingTemplateGaps['objects'][number] = {
      status: 'scanned',
      objectApiName: 'Lead',
      label: 'Lead',
      sampled: 3,
      personal: 5,
      uncovered: [],
    };
    expect(gapLines({ ...gaps, notRead: [], proposed: [], objects: [covered] }, 'x')).toEqual([
      '  personal fields no rule of the template masks (the inventory read the last 200 records ' +
        'of each object, 7 requests): none',
    ]);
  });

  it('says no “none” while a field the org classifies is hidden', () => {
    const hiddenOnly: MaskingTemplateGaps['objects'][number] = {
      status: 'scanned',
      objectApiName: 'Contact',
      label: 'Contact',
      sampled: 3,
      personal: 2,
      uncovered: [],
      hiddenClassified: [
        {
          fieldApiName: 'Reference__c',
          orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
        },
      ],
    };
    const lines = gapLines({ ...gaps, notRead: [], proposed: [], objects: [hiddenOnly] }, 'x');
    expect(lines[0]?.endsWith('none')).toBe(false);
    expect(lines.join('\n')).toContain('Contact.Reference__c: classified by the org (GDPR)');
  });

  it('says no “none” while the org refused its classification', () => {
    const lead = gaps.objects[1];
    const lines = gapLines(
      { ...gaps, notRead: [], proposed: [], objects: lead ? [lead] : [] },
      'x',
    );
    expect(lines.some((line) => line.endsWith('none'))).toBe(false);
    expect(lines[0]).toContain('this list is not whole for Lead');
    expect(gapsWhole(gaps)).toBe(false);
    expect(gapsWhole({ ...gaps, objects: gaps.objects.slice(0, 1) })).toBe(true);
  });
});
