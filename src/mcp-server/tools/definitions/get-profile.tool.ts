/**
 * @fileoverview Fetch a researcher's public profile from ORCID: name, other names,
 * biography, keywords, researcher URLs, external identifiers (Scopus ID, ResearcherID,
 * etc.) with who added each, public email addresses with their verified flags, and
 * countries; on request, the record's history (created when and how, claimed,
 * verified-email flags) from `/record`.
 * @module mcp-server/tools/definitions/get-profile.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  deactivatedNameNotice,
  deprecatedIdNotice,
} from '@/mcp-server/tools/deprecated-id-notice.js';
import { joinNotices } from '@/mcp-server/tools/notices.js';
import { SourceSchema, sourcesText } from '@/mcp-server/tools/record-sources.js';
import { blockquote, singleLine } from '@/mcp-server/tools/third-party-text.js';
import type { NormalizedRecord } from '@/services/orcid/normalizers.js';
import { orcidIdSchema } from '@/services/orcid/orcid-id.js';
import {
  getOrcidService,
  normalizeOrcidId,
  type RecordResult,
} from '@/services/orcid/orcid-service.js';
import { WITHHELD_RECORD_ERRORS } from '@/services/orcid/withheld-record.js';

/** Joins the empty-section labels as an English "or" list: `a, b, or c`. */
const orList = new Intl.ListFormat('en', { type: 'disjunction' });

export const orcidGetProfile = tool('orcid_get_profile', {
  title: 'Get ORCID Researcher Profile',
  description:
    "Fetch a researcher's public profile from ORCID: name, other names, biography, keywords, researcher URLs, external identifiers such as Scopus Author ID, ResearcherID, and Loop profile (each with sources naming who added it and whether it is selfAsserted), public email addresses with their verified flags, and countries. This is the entry point for building a researcher dossier. Pass a bare ORCID iD (0000-0001-2345-6789) or a full URI (https://orcid.org/0000-0001-2345-6789). Set include_history for the record's trust signals: when and how it was created, whether the researcher claimed it, and whether it has a verified email, private addresses included. The profile contains only publicly visible data — researchers control visibility per field.",
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },

  input: z.object({
    orcid_id: orcidIdSchema,
    include_history: z
      .boolean()
      .default(false)
      .describe(
        "Also return the record's history. Reads ORCID's full record instead of the person section; for a researcher with many works that upstream response can exceed 10 MB, and the first call for such a record can time out while ORCID builds it, so call again after a timeout. This tool still returns only the profile and its history. Set it only when the trust signals are needed.",
      ),
  }),

  inputAliases: {
    orcid: 'orcid_id',
  },

  output: z.object({
    orcidId: z.string().describe('Normalized ORCID iD (bare format without URI prefix).'),
    orcidUri: z.string().describe('Full ORCID URI (https://orcid.org/{id}).'),
    givenNames: z.string().optional().describe('Given (first) name, if publicly visible.'),
    familyName: z.string().optional().describe('Family (last) name, if publicly visible.'),
    creditName: z.string().optional().describe('Published credit name, if set.'),
    otherNames: z
      .array(z.string().describe('Alternative name.'))
      .describe('Other names listed on the ORCID record.'),
    biography: z.string().optional().describe('Researcher biography, if publicly visible.'),
    keywords: z
      .array(z.string().describe('Keyword term.'))
      .describe('Research keywords set by the researcher.'),
    researcherUrls: z
      .array(
        z
          .object({
            name: z.string().optional().describe('Label for this URL.'),
            url: z.string().describe('URL value.'),
          })
          .describe('Researcher URL entry.'),
      )
      .describe('Researcher-provided URLs (personal site, lab page, blog, etc.).'),
    externalIdentifiers: z
      .array(
        z
          .object({
            type: z
              .string()
              .describe('Identifier type (e.g. Scopus Author ID, ResearcherID, Loop).'),
            value: z.string().describe('Identifier value.'),
            url: z.string().optional().describe('Resolver URL for this identifier, if provided.'),
            relationship: z.string().optional().describe('Relationship type (self or part-of).'),
            sources: z
              .array(SourceSchema)
              .describe(
                'The party that added this external identifier to the ORCID record — a member system such as Scopus - Elsevier or Web of Science, on its own account or on behalf of the researcher. Empty when ORCID records no source.',
              ),
          })
          .describe('External identifier linking to another scholarly system.'),
      )
      .describe(
        'External identifiers from scholarly systems (Scopus, Web of Science, Loop, etc.).',
      ),
    emails: z
      .array(
        z
          .object({
            email: z.string().describe('Email address.'),
            primary: z
              .boolean()
              .optional()
              .describe('True when this is the primary email address.'),
            verified: z
              .boolean()
              .optional()
              .describe(
                'Whether ORCID marks the address verified, exactly as published; absent when ORCID omits it. ORCID shows only verified addresses publicly, so this reads true in practice — history.verifiedEmail is the signal that covers private addresses.',
              ),
          })
          .describe('Email address entry.'),
      )
      .describe('Publicly visible email addresses.'),
    countries: z
      .array(z.string().describe('ISO 3166-1 alpha-2 country code.'))
      .describe("Countries listed in the researcher's address section."),
    history: z
      .object({
        createdDate: z
          .string()
          .optional()
          .describe('When the ORCID record was created (its submission date), ISO 8601 UTC.'),
        creationMethod: z
          .string()
          .optional()
          .describe(
            'How the record was created, as ORCID publishes it: API (by a member organization), DIRECT, MEMBER_REFERRED, or WEBSITE.',
          ),
        claimed: z
          .boolean()
          .optional()
          .describe(
            'Whether the researcher has claimed the record. A record a member organization creates through the API stays unclaimed until the researcher takes control of it.',
          ),
        verifiedEmail: z
          .boolean()
          .optional()
          .describe(
            'Whether the record has at least one verified email address, private addresses included.',
          ),
        verifiedPrimaryEmail: z
          .boolean()
          .optional()
          .describe("Whether the record's primary email address is verified, public or not."),
        lastModifiedDate: z
          .string()
          .optional()
          .describe('When the record was last modified, ISO 8601 UTC.'),
      })
      .optional()
      .describe(
        "The record's history, present only with include_history. Each field is present only when ORCID published it.",
      ),
  }),

  // Agent-facing context: names the empty sections on both surfaces, since format()
  // renders only the sections that carry data.
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Notes on this profile, in order: for a deprecated iD, the primary iD it was merged into; that the name is not available because ORCID replaced it with its deactivation placeholder, whose given and family names are then omitted; and the sections with no public data — ORCID visibility is set per field, so an empty section may be private.',
      ),
  },

  errors: [
    {
      reason: 'profile_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The ORCID iD does not correspond to a registered researcher.',
      recovery:
        'Verify the ORCID iD is correct and try orcid_search_researchers to find valid iDs.',
    },
    ...WITHHELD_RECORD_ERRORS,
  ],

  async handler(input, ctx) {
    const service = getOrcidService();
    ctx.log.info('orcid_get_profile', {
      orcidId: input.orcid_id,
      includeHistory: input.include_history,
    });

    // One request either way: `/record` carries the same person section plus its history.
    let record: RecordResult<NormalizedRecord>;
    try {
      record = input.include_history
        ? await service.getRecord(input.orcid_id, ctx)
        : await service
            .getPerson(input.orcid_id, ctx)
            .then(({ orcidId, data }) => ({ orcidId, data: { person: data } }));
    } catch (err) {
      if (err instanceof McpError && err.code === JsonRpcErrorCode.NotFound) {
        throw ctx.fail(
          'profile_not_found',
          `ORCID iD ${normalizeOrcidId(input.orcid_id)} not found`,
        );
      }
      throw err;
    }
    const {
      orcidId: bareId,
      data: { person, history },
    } = record;

    ctx.log.info('orcid_get_profile completed', {
      orcidId: bareId,
      hasName: !!(person.givenNames || person.familyName),
      keywordCount: person.keywords.length,
      externalIdCount: person.externalIdentifiers.length,
    });

    // A placeholder name is known to be unavailable, not possibly private, so it is not listed.
    const sections: [label: string, isEmpty: boolean][] = [
      [
        'name',
        !person.namePlaceholder && !person.givenNames && !person.familyName && !person.creditName,
      ],
      ['other names', person.otherNames.length === 0],
      ['biography', !person.biography],
      ['keywords', person.keywords.length === 0],
      ['researcher URLs', person.researcherUrls.length === 0],
      ['external identifiers', person.externalIdentifiers.length === 0],
      ['email addresses', person.emails.length === 0],
      ['countries', person.countries.length === 0],
    ];
    const emptySections = sections.filter(([, isEmpty]) => isEmpty).map(([label]) => label);
    const notice = joinNotices(
      deprecatedIdNotice(normalizeOrcidId(input.orcid_id), bareId),
      person.namePlaceholder && deactivatedNameNotice(bareId),
      emptySections.length > 0 &&
        `This profile has no public ${orList.format(emptySections)}. Researchers set ORCID visibility per field, so a section can be private rather than empty.`,
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      orcidId: bareId,
      orcidUri: `https://orcid.org/${bareId}`,
      ...(person.givenNames && { givenNames: person.givenNames }),
      ...(person.familyName && { familyName: person.familyName }),
      ...(person.creditName && { creditName: person.creditName }),
      otherNames: person.otherNames,
      ...(person.biography && { biography: person.biography }),
      keywords: person.keywords,
      researcherUrls: person.researcherUrls,
      externalIdentifiers: person.externalIdentifiers,
      emails: person.emails,
      countries: person.countries,
      ...(history && { history }),
    };
  },

  format: (result) => {
    const lines: string[] = [`## ORCID Profile: ${result.orcidId}`];

    const nameParts = [result.givenNames, result.familyName].filter(Boolean);
    if (nameParts.length) lines.push(`**Name:** ${singleLine(nameParts.join(' '))}`);
    if (result.creditName) lines.push(`**Credit Name:** ${singleLine(result.creditName)}`);
    if (result.otherNames.length) {
      lines.push(`**Other Names:** ${result.otherNames.map(singleLine).join(', ')}`);
    }
    lines.push(`**ORCID URI:** ${result.orcidUri}`);

    if (result.biography) {
      lines.push('', '### Biography', blockquote(result.biography));
    }

    if (result.keywords.length) {
      lines.push('', `**Keywords:** ${result.keywords.map(singleLine).join(', ')}`);
    }

    if (result.externalIdentifiers.length) {
      lines.push('', '### External Identifiers');
      for (const id of result.externalIdentifiers) {
        const rel = id.relationship ? ` [${id.relationship}]` : '';
        const url = id.url ? ` (${singleLine(id.url)})` : '';
        const sources = sourcesText(id.sources);
        const source = sources ? `, source: ${sources}` : '';
        lines.push(`- **${singleLine(id.type)}:** ${singleLine(id.value)}${url}${rel}${source}`);
      }
    }

    if (result.researcherUrls.length) {
      lines.push('', '### Researcher URLs');
      for (const ru of result.researcherUrls) {
        lines.push(`- ${ru.name ? `**${singleLine(ru.name)}:** ` : ''}${singleLine(ru.url)}`);
      }
    }

    if (result.emails.length) {
      lines.push('', '### Emails');
      for (const e of result.emails) {
        const verified =
          e.verified === undefined ? '' : e.verified ? ' (verified)' : ' (unverified)';
        lines.push(`- ${e.email}${e.primary ? ' (primary)' : ''}${verified}`);
      }
    }

    if (result.countries.length) {
      lines.push('', `**Countries:** ${result.countries.join(', ')}`);
    }

    if (result.history) {
      const h = result.history;
      const fields: [label: string, value: string | boolean | undefined][] = [
        ['Created', h.createdDate],
        ['Creation Method', h.creationMethod],
        ['Claimed', h.claimed],
        ['Verified Email', h.verifiedEmail],
        ['Verified Primary Email', h.verifiedPrimaryEmail],
        ['Last Modified', h.lastModifiedDate],
      ];
      // One line per field ORCID published; an empty history renders no section.
      const history = fields.flatMap(([label, value]) =>
        value === undefined ? [] : [`**${label}:** ${value}`],
      );
      if (history.length) lines.push('', '### Record History', ...history);
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
