/**
 * @fileoverview How a record tool reports an ORCID iD whose record is not what it looks like: the
 * notice naming both iDs of a deprecated (merged) iD, the sentence for a name ORCID replaced with
 * its deactivation placeholder, the `/person` probe used for merge checks on non-redirecting
 * endpoints and profile-existence checks on detail 404s, and the disclosures when that probe
 * could not run.
 * @module mcp-server/tools/deprecated-id-notice
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { andList } from '@/mcp-server/tools/notices.js';
import type { OrcidService } from '@/services/orcid/orcid-service.js';
import { isWithheldRecordError } from '@/services/orcid/withheld-record.js';

/**
 * Longest the merge check waits once the request it follows has answered. The call's own
 * deadline still caps it, so a hung `/person` delays a ready answer by at most this long.
 */
const MERGE_CHECK_MAX_WAIT_MS = 10_000;

/**
 * Notice naming both iDs when `orcidId`, the iD the record was served under, differs from the
 * canonical `requestedId`; an empty string otherwise. Both are validated ORCID iDs (digits,
 * hyphens, and `X`), so neither needs Markdown escaping.
 */
export function deprecatedIdNotice(requestedId: string, orcidId: string): string {
  return requestedId === orcidId
    ? ''
    : `ORCID iD ${requestedId} is deprecated: ORCID merged it into ${orcidId}, and this response reports that primary record. Use ${orcidId} in later calls.`;
}

/**
 * The sentence for a record whose `/person` name is ORCID's deactivation placeholder. `orcidId`
 * is a validated ORCID iD, so it needs no Markdown escaping.
 */
export function deactivatedNameNotice(orcidId: string): string {
  return `ORCID iD ${orcidId} was deactivated: ORCID replaced the name on this record with a placeholder, so the person's name is not available.`;
}

/**
 * The sentence naming each search row ORCID's search index lists under its deactivation
 * placeholder, in the order given; an empty string for none. The index can lag the record, so
 * it states what the row holds and points to the live profile. The iDs are validated ORCID iDs,
 * so none needs Markdown escaping.
 */
export function indexedPlaceholderNotice(orcidIds: readonly string[]): string {
  if (orcidIds.length === 0) return '';
  return orcidIds.length === 1
    ? `ORCID's search index lists ORCID iD ${orcidIds[0]} under the placeholder name ORCID writes on deactivation, so no name is given for it here; orcid_get_profile shows the record's current state.`
    : `ORCID's search index lists ORCID iDs ${andList.format(orcidIds)} under the placeholder name ORCID writes on deactivation, so no names are given for them here; orcid_get_profile shows each record's current state.`;
}

/**
 * What `/person` said about an iD: `answered` with the iD ORCID serves the record under (a
 * merged iD's primary), `not_found` for a 404, or `failed` for anything else, the wait bound
 * and a request the call deadline left no time for included. A record ORCID withholds is no
 * answer: {@link checkMerge} rethrows that failure.
 */
export type MergeCheck =
  { status: 'answered'; orcidId: string } | { status: 'not_found' } | { status: 'failed' };

/**
 * Ask `/person`, which redirects a merged iD, whether `requestedId` was merged into another
 * iD. Used where ORCID answers a merged iD empty or not-found instead of redirecting it. Waits
 * at most {@link MERGE_CHECK_MAX_WAIT_MS} and never past the call deadline. Rethrows the
 * caller's cancellation, and the failure for a record ORCID withholds (locked, unclaimed,
 * deactivated), which ORCID answers on `/person` while the endpoint asked first answers empty
 * or not-found. Every other failure but a 404 is logged and returned as `failed`.
 */
export async function checkMerge(
  service: Pick<OrcidService, 'getPerson'>,
  requestedId: string,
  ctx: Context,
): Promise<MergeCheck> {
  try {
    const person = await service.getPerson(requestedId, ctx, {
      maxWaitMs: MERGE_CHECK_MAX_WAIT_MS,
    });
    return { status: 'answered', orcidId: person.orcidId };
  } catch (error) {
    if (ctx.signal.aborted || isWithheldRecordError(error)) throw error;
    if (error instanceof McpError && error.code === JsonRpcErrorCode.NotFound)
      return { status: 'not_found' };
    ctx.log.warning('Merge check on /person failed; returning the answer unconfirmed.', {
      orcidId: requestedId,
    });
    return { status: 'failed' };
  }
}

/** What each answer a failed merge check leaves standing calls unconfirmed. */
const UNCONFIRMED = {
  'empty-summary': 'its existence and this empty result are unconfirmed',
  'unresolved-works': 'the put-codes that did not resolve are unconfirmed',
  'missing-allocation': 'this not-found answer is unconfirmed',
} as const;

/**
 * The sentence an answer opens with when its merge check `failed`: it names the requested iD,
 * says the check could not run and what that leaves unconfirmed, and tells the caller to call
 * again. `requestedId` is a validated ORCID iD, so it needs no Markdown escaping.
 */
export function mergeCheckFailedNotice(
  requestedId: string,
  answer: keyof typeof UNCONFIRMED,
): string {
  return `ORCID iD ${requestedId} could not be checked for a merge into another iD, so ${UNCONFIRMED[answer]}; call again before relying on this answer.`;
}

/**
 * The sentence a detail not-found error adds when `/person` could not confirm whether a
 * redirecting endpoint's 404 came from an unknown iD or a missing deposit. `requestedId` is
 * a validated ORCID iD, so it needs no Markdown escaping.
 */
export function existenceCheckFailedNotice(requestedId: string): string {
  return `Whether ORCID iD ${requestedId} exists could not be confirmed, so this not-found answer is unconfirmed; call again before relying on this answer.`;
}
