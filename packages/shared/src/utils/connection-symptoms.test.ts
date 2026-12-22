import { describe, expect, it } from 'vitest';
import { SF_CLI_TIMED_OUT_MESSAGE } from '../constants/defaults.js';
import { connectionSymptomsOf } from './connection-symptoms.js';

describe('connectionSymptomsOf', () => {
  it('reads a CLI that printed nothing, as each of its reads says it', () => {
    for (const message of [
      'sf org list --json ended without an error and printed nothing, so there are no orgs to read.',
      'SF CLI failed with no output: Command failed: sf org list --json',
      'No JSON found in output (0 chars): ',
      'sf org login web failed without saying why.',
    ]) {
      expect(connectionSymptomsOf(message, 'SFDX_IMPORT_FAILED')).toEqual({
        noOutput: true,
        timeLimit: false,
      });
    }
  });

  it('reads a time limit in the message, or in the code that means one', () => {
    expect(connectionSymptomsOf('sf org login web did not finish within 120 s.', null)).toEqual({
      noOutput: false,
      timeLimit: true,
    });
    expect(connectionSymptomsOf('It ran 30.0 s, its 30 s limit, and exited.', null).timeLimit).toBe(
      true,
    );
    expect(connectionSymptomsOf(SF_CLI_TIMED_OUT_MESSAGE, null).timeLimit).toBe(true);
    expect(connectionSymptomsOf('', 'SF_CLI_TIMED_OUT').timeLimit).toBe(true);
    expect(connectionSymptomsOf(null, 'REQUEST_TIMED_OUT').timeLimit).toBe(true);
  });

  it('reads neither in what Salesforce or the CLI said', () => {
    for (const message of [
      'INVALID_LOGIN: Invalid username, password, security token; or user locked out.',
      'No JSON found in output (41 chars): command not found',
      null,
    ]) {
      expect(connectionSymptomsOf(message, 'AUTH_FAILED')).toEqual({
        noOutput: false,
        timeLimit: false,
      });
    }
  });
});
