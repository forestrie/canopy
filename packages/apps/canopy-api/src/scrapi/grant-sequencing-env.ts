export interface GrantSequencingResult {
  /** Status URL path: /logs/{bootstrap}/{owner}/entries/{inner} (caller prepends origin). */
  statusUrlPath: string;
  /** Lowercase hex inner hash (for storage path and status URL). */
  innerHex: string;
  /** Owner log UUID (authority log). */
  ownerLogIdUuid: string;
  /** True if the queue already held (owner log, inner), pending or sequenced: nothing was enqueued. */
  duplicate: boolean;
}

export interface GrantSequencingEnv {
  sequencingQueue: DurableObjectNamespace;
  shardCountStr: string;
}
