/** Why a call to an org failed, told apart for a page to say it in its own language. */
export interface WhyCallFailed {
  /**
   * `network`: the call broke, or never reached the org; `proxy`: the proxy of
   * the machine refused it; `session`: the org no longer takes the session;
   * `refused`: anything else the org answered.
   */
  cause: 'network' | 'proxy' | 'session' | 'refused';
  /**
   * The network's word (`ECONNRESET`), the HTTP status the proxy answered, or
   * what the org said. Absent where there is no more to say.
   */
  said?: string;
}
