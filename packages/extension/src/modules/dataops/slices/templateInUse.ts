/**
 * Why a template is not deleted while a masking of it in slices is open, on
 * whatever org: its rules gone, the run is never resumed, and its set stayed
 * open with nothing left to name it by.
 *
 * @param name - The template.
 * @param set - The set of the open run, and the org it masks.
 * @param ways - The words for a resume and for giving up, where a person reads
 *   them away from the command line; left out on the command line, whose rules
 *   come from a file.
 */
export function templateInUseMessage(
  name: string,
  set: { setId: string; orgName: string },
  ways?: { resume: string; abandon: string },
): string {
  return (
    `Template "${name}" was not deleted: set ${set.setId} of its masking run in slices is ` +
    `still open on ${set.orgName}. ` +
    (ways === undefined
      ? 'Resume it to its end with the rules it began with (--resume), or give it up ' +
        `(--abandon ${set.setId}): its masked slices stay to restore.`
      : `Resume it to its end (${ways.resume}), or give it up (${ways.abandon}): its masked ` +
        'slices stay to restore. Then delete the template.')
  );
}
