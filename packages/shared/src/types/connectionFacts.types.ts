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

/**
 * What an answer of the bridge says of a connection that failed it, beside the
 * host's own words: by these the panel says it in the interface language, and
 * offers what renews a session that ended.
 */
export interface ConnectionTold {
  /** The code the panel words it by; none where the host's own words are kept. */
  code?: string;
  /** The org it failed on. */
  orgId?: string;
  connection?: ConnectionFacts;
  /** The host's words before what it says of the session. */
  said?: string;
  /** Set when the org takes the session no longer. */
  sessionEnded?: true;
  /** What took the target of a clone stopped part way, and the code it is worded by. */
  targetLost?: { loss: string; code?: string };
}
