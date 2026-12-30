/**
 * The mapping of the replays of a checkpoint into an org.
 */

import {
  SasReferenceIdMappingStore,
  type RecordedLoad,
  type SasReferenceIdMappingStoreOptions,
} from './SasReferenceIdMappingStore.js';

/**
 * The mapping of a checkpoint's replays into one org: its file named by the
 * Organization Id the org answered with, as the command line and the panel
 * both find it (`ReplayStore`), its loads told of under the id the request
 * registers the org by — what a removal, a verification and a reload connect
 * to the org with, and compare the request's org to.
 */
export class ReplayMappingStore extends SasReferenceIdMappingStore {
  constructor(
    dir: string,
    options: SasReferenceIdMappingStoreOptions,
    private readonly registeredAs: string,
  ) {
    super(dir, options);
  }

  override async recorded(): Promise<RecordedLoad | undefined> {
    const load = await super.recorded();
    return load && { ...load, orgId: this.registeredAs };
  }

  override async recordedLoads(): Promise<RecordedLoad[]> {
    return (await super.recordedLoads()).map((load) => ({ ...load, orgId: this.registeredAs }));
  }

  override async loadsToTakeBack(): Promise<RecordedLoad[]> {
    return (await super.loadsToTakeBack()).map((load) => ({ ...load, orgId: this.registeredAs }));
  }
}
