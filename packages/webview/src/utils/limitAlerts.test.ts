import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LIMIT_ALERT_KEYS } from './limitAlerts';

describe('LIMIT_ALERT_KEYS', () => {
  it('words the alert of every limit the extension watches', () => {
    // One left out would show the extension's English, in every language.
    const watched = readFileSync(
      join(__dirname, '../../../extension/src/modules/monitor/defaultAlertDefinitions.ts'),
      'utf8',
    );
    const ids = [...watched.matchAll(/^ {4}id: '([^']+)'/gm)].map(([, id]) => id);
    expect(ids).not.toEqual([]);
    expect(Object.keys(LIMIT_ALERT_KEYS).sort()).toEqual(ids.sort());
  });
});
