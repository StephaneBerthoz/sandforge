import { describe, expect, it } from 'vitest';
import { SfNoAnswerError, sfIsMissing } from './SfNoAnswerError.js';

describe('SfNoAnswerError', () => {
  it('says why sf gave no answer beside its words', () => {
    const err = new SfNoAnswerError('timeout', 'sf did not answer within 30 s');

    expect(err).toBeInstanceOf(Error);
    expect(err).toMatchObject({
      name: 'SfNoAnswerError',
      why: 'timeout',
      message: 'sf did not answer within 30 s',
    });
  });
});

describe('sfIsMissing', () => {
  it('reads a CLI that could not be started, from Node on any platform', () => {
    expect(sfIsMissing({ code: 'ENOENT' }, 'linux')).toBe(true);
    expect(sfIsMissing({ code: 'ENOENT' }, 'win32')).toBe(true);
    expect(sfIsMissing({ code: 1 }, 'linux')).toBe(false);
    expect(sfIsMissing(undefined, 'win32')).toBe(false);
  });

  it('reads it from cmd.exe by its exit code, under either name Node gives it, or by its words', () => {
    const words = "'sf' is not recognized as an internal or external command,";

    expect(sfIsMissing({ status: 9009 }, 'win32')).toBe(true);
    expect(sfIsMissing({ code: 9009 }, 'win32')).toBe(true);
    expect(sfIsMissing({ code: 1, stderr: words }, 'win32')).toBe(true);
    expect(sfIsMissing({ code: 9009, stderr: words }, 'linux')).toBe(false);
  });
});
