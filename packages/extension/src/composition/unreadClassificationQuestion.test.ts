import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  window: { showWarningMessage: vi.fn() },
  l10n: {
    t: (message: string, ...args: unknown[]): string =>
      message.replace(/\{(\d+)\}/g, (_m, i: string) => String(args[Number(i)] ?? '')),
  },
}));

import * as vscode from 'vscode';
import { confirmUnreadClassification, unreadObjectLines } from './unreadClassificationQuestion.js';

const NO_ACCESS = 'INSUFFICIENT_ACCESS';
const unread = [
  { objectApiName: 'Contact', message: NO_ACCESS },
  { objectApiName: 'Lead', message: 'QUERY_TIMEOUT' },
  { objectApiName: 'Case', message: NO_ACCESS },
];

const shown = vi.mocked(vscode.window.showWarningMessage) as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => shown.mockReset());

describe('unreadObjectLines', () => {
  it('says each answer of the org once, with the objects it was given for', () => {
    expect(unreadObjectLines(unread)).toEqual([
      '• Contact, Case: INSUFFICIENT_ACCESS',
      '• Lead: QUERY_TIMEOUT',
    ]);
  });

  it('names twelve objects of an answer, and how many more there are', () => {
    const many = Array.from({ length: 14 }, (_, i) => ({
      objectApiName: `Thing_${i}__c`,
      message: NO_ACCESS,
    }));
    const [line, ...others] = unreadObjectLines(many);
    expect(others).toEqual([]);
    expect(line).toContain('Thing_11__c and 2 more: INSUFFICIENT_ACCESS');
    expect(line).not.toContain('Thing_12__c');
  });
});

describe('confirmUnreadClassification', () => {
  it.each([
    ['apexClass', 'SandForge: confirm this Apex test class', /is written in it as the org holds/],
    ['replay', 'SandForge: confirm this replay', /writes a field .* as the checkpoint holds it/],
    ['masking', 'SandForge: confirm this masking', /it leaves a field .* as it is/],
    ['erasure', 'SandForge: confirm this erasure', /it leaves a field .* as it is/],
  ] as const)(
    'names the org, its objects, what stays and the permission to give, of the act %s',
    async (act, title, stays) => {
      shown.mockResolvedValue(undefined);
      await confirmUnreadClassification({ act, org: 'UAT', unread });
      const [said, { modal, detail }] = shown.mock.calls[0] as [
        string,
        { modal: boolean; detail: string },
      ];
      expect(said).toBe(title);
      expect(modal).toBe(true);
      expect(detail).toMatch(stays);
      expect(detail).toContain('connects to UAT as the View Setup and Configuration permission');
      expect(detail.split('\n').slice(1)).toEqual(unreadObjectLines(unread));
    },
  );

  it('goes on only when its button is pressed', async () => {
    const question = { act: 'masking', org: 'UAT', unread } as const;
    shown.mockResolvedValueOnce('Execute').mockResolvedValueOnce(undefined);
    expect(await confirmUnreadClassification(question)).toBe(true);
    expect(await confirmUnreadClassification(question)).toBe(false);
  });
});
