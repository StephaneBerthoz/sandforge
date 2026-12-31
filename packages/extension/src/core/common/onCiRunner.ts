/**
 * Whether the process runs in a CI job.
 *
 * Its log is read by others, as a pasted output is, and so are the folders it
 * caches and the files it publishes: no secret is left in one
 * (`cli/keptSalt.ts`, `modules/forge/runMaskingKey.ts`).
 */
export function onCiRunner(env: NodeJS.ProcessEnv = process.env): boolean {
  const ci = (env.CI ?? '').trim().toLowerCase();
  return (
    (ci !== '' && ci !== 'false' && ci !== '0') ||
    (env.TF_BUILD ?? '') !== '' ||
    (env.JENKINS_URL ?? '') !== ''
  );
}
