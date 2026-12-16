/**
 * @fileoverview Records ORCID withholds from every public read — locked, not yet claimed, or
 * deactivated — and the error a read of one fails with: a non-retryable `Conflict` whose
 * `data.reason` names the state and whose message is this server's, never ORCID's body text.
 * @module services/orcid/withheld-record
 */

import { conflict, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

/** Why ORCID withholds a record's public data: the `data.reason` of the error a read fails with. */
type WithheldRecordReason = 'record_locked' | 'record_unclaimed' | 'record_deactivated';

/**
 * The 409s a public read can return, keyed by the `error-code` in ORCID's body, each with the
 * message the client sees in place of ORCID's own text. Before serving a public read ORCID
 * refuses, in this order, an unclaimed record created on the researcher's behalf that is still
 * inside ORCID's waiting period (9036), a locked record (9018), and a deactivated one (9044).
 * ORCID's other 409 codes answer writes.
 */
const WITHHELD_RECORDS = new Map<number, { reason: WithheldRecordReason; message: string }>([
  [
    9036,
    {
      reason: 'record_unclaimed',
      message:
        "ORCID does not serve this record yet: it was created on the researcher's behalf and has not been claimed.",
    },
  ],
  [
    9018,
    {
      reason: 'record_locked',
      message: 'ORCID has locked this record, so its public data is unavailable.',
    },
  ],
  [
    9044,
    {
      reason: 'record_deactivated',
      message: 'ORCID has deactivated this record, so its public data is unavailable.',
    },
  ],
]);

const WITHHELD_REASONS = new Set<unknown>([...WITHHELD_RECORDS.values()].map((r) => r.reason));

/**
 * The error for a 409 carrying `errorCode`, or undefined when the code does not say ORCID
 * withholds the record.
 */
export function withheldRecordError(errorCode: number): McpError | undefined {
  const withheld = WITHHELD_RECORDS.get(errorCode);
  return withheld && conflict(withheld.message, { reason: withheld.reason, retryable: false });
}

/**
 * Whether `error` is the failure of a read ORCID refused because it withholds the record. ORCID
 * answers every read of the record the same way, so the error is final for the call.
 */
export function isWithheldRecordError(error: unknown): error is McpError {
  return error instanceof McpError && WITHHELD_REASONS.has(error.data?.reason);
}

/**
 * The `errors[]` entries a tool or resource that reads an ORCID record declares for the failures
 * {@link withheldRecordError} raises. The service throws them, so no handler does.
 */
export const WITHHELD_RECORD_ERRORS = [
  {
    reason: 'record_locked',
    code: JsonRpcErrorCode.Conflict,
    when: 'ORCID has locked the record and withholds its public data.',
    recovery:
      "Treat this record's public data as unavailable; a retry fails the same way while ORCID keeps the record locked.",
    retryable: false,
    thrownBy: 'service',
  },
  {
    reason: 'record_unclaimed',
    code: JsonRpcErrorCode.Conflict,
    when: "The record was created on the researcher's behalf and not yet claimed, and ORCID withholds it during its waiting period.",
    recovery:
      "Call again after the researcher claims the record or ORCID's waiting period for it ends; a retry now fails the same way.",
    retryable: false,
    thrownBy: 'service',
  },
  {
    reason: 'record_deactivated',
    code: JsonRpcErrorCode.Conflict,
    when: 'ORCID has deactivated the record and withholds its public data.',
    recovery:
      "Treat this record's public data as unavailable; a retry fails the same way while the record stays deactivated.",
    retryable: false,
    thrownBy: 'service',
  },
] as const;
