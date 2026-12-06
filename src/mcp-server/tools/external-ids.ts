/**
 * @fileoverview Inline Markdown rendering for deposited external identifiers (`type`, `value`,
 * optional `url` and `relationship`), flattening every field with {@link singleLine}.
 * @module mcp-server/tools/external-ids
 */

import { singleLine } from '@/mcp-server/tools/third-party-text.js';

type FormattableExternalId = {
  readonly type: string;
  readonly value: string;
  readonly url?: string | undefined;
  readonly relationship?: string | undefined;
};

/** Format one external identifier for inline Markdown rendering. */
export function formatExternalId(id: FormattableExternalId): string {
  const urlPart = id.url ? ` (${singleLine(id.url)})` : '';
  const rel = id.relationship ? ` [${singleLine(id.relationship)}]` : '';
  return `${singleLine(id.type)}:${singleLine(id.value)}${urlPart}${rel}`;
}

/** Format a list of external identifiers as a comma-separated inline string. */
export function formatExternalIds(ids: readonly FormattableExternalId[]): string {
  return ids.map(formatExternalId).join(', ');
}
