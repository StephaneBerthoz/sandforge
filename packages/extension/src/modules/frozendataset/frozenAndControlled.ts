/**
 * An extraction pseudonymized, then held to the control, as the page and the
 * command line freeze one.
 *
 * Both read every text of every record, and hold the process a few
 * milliseconds a record: five hundred emails of 60 KB held it 22 seconds in
 * one go, in which no other extension answered. It is given back between two
 * records.
 */

import { lettingOthersAnswer } from '../../core/common/recordByRecord.js';
import { FrozenDatasetAnonymizer, type AnonymizeOptions } from './FrozenDatasetAnonymizer.js';
import {
  NonReidentificationControl,
  type NonReidentificationReport,
} from './NonReidentificationControl.js';
import type { FrozenDataset } from './types.js';

/** What {@link frozenAndControlled} reads: what the pseudonymization does, and who the control names. */
export interface FreezingOptions extends AnonymizeOptions {
  /** Who runs the control, as its report names them. */
  author: string;
}

/** The dataset frozen, and what the control says of it. */
export async function frozenAndControlled({
  author,
  ...options
}: FreezingOptions): Promise<{ frozen: FrozenDataset; report: NonReidentificationReport }> {
  const { extracted, rules, pseudonymizer, schema } = options;
  const frozen = await lettingOthersAnswer(new FrozenDatasetAnonymizer().anonymizing(options));
  const control = new NonReidentificationControl();
  const report = await lettingOthersAnswer(
    control.running(extracted, frozen, rules, { author, pseudonymizer, schema }),
  );
  return { frozen, report };
}
