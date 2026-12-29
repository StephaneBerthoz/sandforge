/** Single entry in the ConfigStore */
export interface ConfigEntry {
  /** JSON-serialized value */
  value: string;
  /** Category for grouping (e.g. 'settings', 'orgs') */
  category: string;
}

/**
 * Backend persistence for ConfigStore.
 * Reads are synchronous (from memory), writes may be fire-and-forget.
 */
export interface ConfigStoreBackend {
  /** Load all persisted entries. Called once at initialization. */
  getData(): Record<string, ConfigEntry>;
  /** Persist all entries. May be fire-and-forget for async backends. */
  setData(data: Record<string, ConfigEntry>): void;
  /**
   * Run a read of the data and the write it leads to with no other process
   * writing in between. Absent of a backend that has no way to: VS Code's
   * globalState, which each window sends its writes to.
   */
  exclusively?<T>(change: () => T): T;
}
