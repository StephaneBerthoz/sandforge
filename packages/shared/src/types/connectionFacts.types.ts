/**
 * What an error message of the bridge says of a connection that failed,
 * beside its code: the panel words the failure with it in the interface
 * language, where the host's message is English. Each is said as it is in
 * every language.
 */
export interface ConnectionFacts {
  /** The org, as SandForge calls it. */
  org?: string;
  /** The proxy the call went through, with what names it: `http://proxy.example:8080 (HTTPS_PROXY)`. */
  proxy?: string;
  /** The system's word for the failure, `ENOTFOUND`, or the day a scratch org expired on, `2026-01-31`. */
  why?: string;
  /** The HTTP status that was answered. */
  status?: number;
}
