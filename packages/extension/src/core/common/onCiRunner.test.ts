import { describe, expect, it } from 'vitest';

import { onCiRunner } from './onCiRunner.js';

describe('whether the process runs in a CI job', () => {
  it.each([
    ['GitHub Actions and GitLab', { CI: 'true' }, true],
    ['Azure DevOps', { TF_BUILD: 'True' }, true],
    ['Jenkins', { JENKINS_URL: 'http://jenkins' }, true],
    ['a terminal', {}, false],
    ['a terminal that says it is none', { CI: 'false' }, false],
    ['a terminal whose variables are empty', { CI: '', TF_BUILD: '', JENKINS_URL: '' }, false],
  ])('of %s', (_where, env, expected) => {
    expect(onCiRunner(env)).toBe(expected);
  });
});
