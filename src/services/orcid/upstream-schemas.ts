/**
 * @fileoverview Consumed ORCID fields validated before normalization; null leaves mean absent.
 * @module services/orcid/upstream-schemas
 */
import { z } from '@cyanheads/mcp-ts-core';
import { AFFILIATION_SUMMARY_KEYS } from './normalizers.js';
import type {
  AffiliationSectionType,
  AffiliationSummaryKey,
  RawAffiliationSection,
  RawAffiliationSummaryEntry,
  RawBulkWorksResponse,
  RawExpandedSearchResponse,
  RawFundingDetail,
  RawFundingsResponse,
  RawPeerReviewDetail,
  RawPeerReviewsResponse,
  RawPerson,
  RawRecord,
  RawResearchResourceDetail,
  RawResearchResourcesResponse,
  RawWorksResponse,
} from './types.js';

/** ORCID represents unset fields with either omission or null. */
const optional = <T extends z.ZodType>(schema: T) =>
  schema.nullish().transform((value) => value ?? undefined);
const text = optional(z.string());
const number = optional(z.number());
const value = optional(z.object({ value: text }));
const date = optional(z.object({ year: value, month: value, day: value }));
/** Epoch milliseconds within the range `Date` represents, so conversion to ISO 8601 holds. */
const timestamp = optional(
  z.object({ value: optional(z.number().int().min(-8.64e15).max(8.64e15)) }),
);
const ref = optional(z.object({ uri: text, path: text, host: text }));
const source = optional(
  z.object({
    'source-orcid': ref,
    'source-client-id': ref,
    'source-name': value,
    'assertion-origin-orcid': ref,
    'assertion-origin-client-id': ref,
    'assertion-origin-name': value,
  }),
);
const organization = z.object({
  name: text,
  address: optional(z.object({ city: text, region: text, country: text })),
  'disambiguated-organization': optional(
    z.object({
      'disambiguated-organization-identifier': text,
      'disambiguation-source': text,
    }),
  ),
});
const externalId = z.object({
  'external-id-type': text,
  'external-id-value': text,
  'external-id-url': value,
  'external-id-normalized': optional(z.object({ value: text, transient: optional(z.boolean()) })),
  'external-id-relationship': text,
});
const personExternalId = externalId.extend({ source });
const externalIds = optional(z.object({ 'external-id': optional(z.array(externalId)) }));
const translatedTitle = optional(z.object({ value: text, 'language-code': text }));
const title = optional(
  z.object({ title: value, subtitle: value, 'translated-title': translatedTitle }),
);
const common = {
  'put-code': number,
  title,
  type: text,
  source,
  url: value,
  'start-date': date,
  'end-date': date,
  'external-ids': externalIds,
};
/** A work's or funding deposit's contributor list; the two differ only in their attributes. */
const contributors = <T extends z.ZodRawShape>(attributes: T) =>
  optional(
    z.object({
      contributor: optional(
        z.array(
          z.object({
            'credit-name': value,
            'contributor-orcid': optional(z.object({ path: text })),
            'contributor-attributes': optional(z.object(attributes)),
          }),
        ),
      ),
    }),
  );
const work = z.object({
  ...common,
  'publication-date': date,
  'journal-title': value,
  'short-description': text,
  'language-code': text,
  citation: optional(z.object({ 'citation-type': text, 'citation-value': text })),
  contributors: contributors({ 'contributor-role': text, 'contributor-sequence': text }),
  'last-modified-date': timestamp,
});
const affiliationSummary = z.object({
  ...common,
  organization: optional(organization),
  'department-name': text,
  'role-title': text,
  'last-modified-date': timestamp,
});
const ALL_AFFILIATION_SUMMARY_KEYS = Object.values(AFFILIATION_SUMMARY_KEYS);

/**
 * Per-section schema for ORCID affiliation endpoints (`/employments`, `/educations`, etc.).
 * Requires an `affiliation-group` array (empty when a section has no entries, never absent or
 * null) and each summary wrapper to carry only this section's singular key.
 */
function affiliationSection<K extends AffiliationSummaryKey>(
  summaryKey: K,
): z.ZodType<RawAffiliationSection> {
  const siblingKeys = ALL_AFFILIATION_SUMMARY_KEYS.filter((k) => k !== summaryKey);
  return envelope({
    'affiliation-group': z.array(
      z
        .object({
          summaries: optional(
            z.array(
              z
                .object({ [summaryKey]: affiliationSummary })
                .passthrough()
                .refine(
                  (entry) =>
                    Object.hasOwn(entry, summaryKey) &&
                    siblingKeys.every((k) => !Object.hasOwn(entry, k)),
                  `Expected ${summaryKey} envelope.`,
                )
                .transform(
                  (entry): RawAffiliationSummaryEntry => ({
                    [summaryKey]: entry[summaryKey],
                  }),
                ),
            ),
          ),
        })
        .refine(
          (group) => Object.hasOwn(group, 'summaries'),
          'Missing affiliation summaries envelope.',
        ),
    ),
  });
}
const funding = z.object({
  ...common,
  'display-index': text,
  organization: optional(organization),
});
/** The person section, served alone by `/person` and inside `/record`. */
const person = {
  name: optional(z.object({ 'given-names': value, 'family-name': value, 'credit-name': value })),
  'other-names': optional(
    z.object({
      'other-name': optional(z.array(z.object({ content: text, 'display-index': number }))),
    }),
  ),
  biography: optional(z.object({ content: text })),
  keywords: optional(z.object({ keyword: optional(z.array(z.object({ content: text }))) })),
  'researcher-urls': optional(
    z.object({ 'researcher-url': optional(z.array(z.object({ 'url-name': text, url: value }))) }),
  ),
  'external-identifiers': optional(
    z.object({ 'external-identifier': optional(z.array(personExternalId)) }),
  ),
  emails: optional(
    z.object({
      email: optional(
        z.array(
          z.object({
            email: text,
            primary: optional(z.boolean()),
            verified: optional(z.boolean()),
          }),
        ),
      ),
    }),
  ),
  addresses: optional(
    z.object({
      address: optional(z.array(z.object({ country: value, primary: optional(z.boolean()) }))),
    }),
  ),
};
const hosts = optional(z.object({ organization: optional(z.array(organization)) }));
const resource = z.object({
  'put-code': number,
  source,
  proposal: optional(
    z.object({
      title,
      hosts,
      'external-ids': externalIds,
      'start-date': date,
      'end-date': date,
      url: value,
    }),
  ),
  'resource-item': optional(
    z.array(
      z.object({
        'resource-name': text,
        'resource-type': text,
        hosts,
        'external-ids': externalIds,
        url: value,
      }),
    ),
  ),
});

/**
 * Error documents are not empty records. Unknown fields remain allowed, including on
 * sparse records; these markers distinguish ORCID's error envelope from record data.
 */
const envelope = <T extends z.ZodRawShape>(shape: T) =>
  z
    .object({
      ...shape,
      'response-code': z.never().optional(),
      'error-code': z.never().optional(),
      'developer-message': z.never().optional(),
      'user-message': z.never().optional(),
    })
    .passthrough()
    .refine(
      (record) => Object.keys(shape).some((key) => Object.hasOwn(record, key)),
      'Missing endpoint envelope.',
    );

/** Endpoint-specific consumed response schemas, with unknown metadata ignored. */
export const upstreamSchemas: {
  search: z.ZodType<RawExpandedSearchResponse>;
  person: z.ZodType<RawPerson>;
  record: z.ZodType<RawRecord>;
  works: z.ZodType<RawWorksResponse>;
  affiliations: Record<AffiliationSectionType, z.ZodType<RawAffiliationSection>>;
  fundings: z.ZodType<RawFundingsResponse>;
  fundingDetail: z.ZodType<RawFundingDetail>;
  peerReviews: z.ZodType<RawPeerReviewsResponse>;
  peerReviewDetail: z.ZodType<RawPeerReviewDetail>;
  bulkWorks: z.ZodType<RawBulkWorksResponse>;
  resources: z.ZodType<RawResearchResourcesResponse>;
  resourceDetail: z.ZodType<RawResearchResourceDetail>;
} = {
  search: envelope({
    'num-found': number,
    'expanded-result': optional(
      z.array(
        z.object({
          'orcid-id': text,
          'given-names': text,
          'family-names': text,
          'credit-name': text,
          'other-name': optional(z.array(z.string())),
          email: optional(z.array(z.string())),
          'institution-name': optional(z.array(z.string())),
        }),
      ),
    ),
  }),
  person: envelope(person),
  record: envelope({
    history: optional(
      z.object({
        'creation-method': text,
        'submission-date': timestamp,
        'last-modified-date': timestamp,
        claimed: optional(z.boolean()),
        'verified-email': optional(z.boolean()),
        'verified-primary-email': optional(z.boolean()),
      }),
    ),
    person: optional(z.object(person)),
  }),
  works: envelope({
    group: optional(
      z.array(
        z
          .object({
            'last-modified-date': timestamp,
            'work-summary': optional(z.array(work)),
            'external-ids': externalIds,
          })
          .refine(
            (group) => Object.hasOwn(group, 'work-summary'),
            'Missing work summary envelope.',
          ),
      ),
    ),
  }),
  affiliations: {
    employment: affiliationSection(AFFILIATION_SUMMARY_KEYS.employment),
    education: affiliationSection(AFFILIATION_SUMMARY_KEYS.education),
    'invited-positions': affiliationSection(AFFILIATION_SUMMARY_KEYS['invited-positions']),
    distinctions: affiliationSection(AFFILIATION_SUMMARY_KEYS.distinctions),
    memberships: affiliationSection(AFFILIATION_SUMMARY_KEYS.memberships),
    qualifications: affiliationSection(AFFILIATION_SUMMARY_KEYS.qualifications),
    services: affiliationSection(AFFILIATION_SUMMARY_KEYS.services),
  },
  fundings: envelope({
    group: optional(
      z.array(
        z
          .object({ 'funding-summary': optional(z.array(funding)) })
          .refine(
            (group) => Object.hasOwn(group, 'funding-summary'),
            'Missing funding summary envelope.',
          ),
      ),
    ),
  }),
  fundingDetail: envelope({
    ...funding.shape,
    'put-code': z.number().int().positive().safe(),
    'short-description': text,
    amount: optional(z.object({ value: text, 'currency-code': text })),
    'organization-defined-type': value,
    contributors: contributors({ 'contributor-role': text }),
  }),
  peerReviews: envelope({
    group: optional(
      z.array(
        z
          .object({
            'external-ids': externalIds,
            'peer-review-group': optional(
              z.array(
                z.object({
                  'peer-review-summary': optional(
                    z.array(
                      z.object({
                        'put-code': number,
                        source,
                        'reviewer-role': text,
                        'review-type': text,
                        'completion-date': date,
                        'review-group-id': text,
                        'external-ids': externalIds,
                        'convening-organization': optional(organization),
                        'review-url': value,
                      }),
                    ),
                  ),
                }),
              ),
            ),
          })
          .refine(
            (group) => Object.hasOwn(group, 'peer-review-group'),
            'Missing peer review group envelope.',
          ),
      ),
    ),
  }),
  peerReviewDetail: envelope({
    'put-code': z.number().int().positive().safe(),
    source,
    'reviewer-role': text,
    'review-type': text,
    'review-completion-date': date,
    'review-group-id': text,
    'review-identifiers': externalIds,
    'review-url': value,
    'convening-organization': optional(organization),
    'subject-name': title,
    'subject-type': text,
    'subject-container-name': value,
    'subject-external-identifier': optional(externalId),
    'subject-url': value,
  }),
  bulkWorks: envelope({
    bulk: optional(
      z.array(
        z.union([
          z.object({ work, error: z.never().optional() }),
          z.object({
            error: z.object({
              'put-code': number,
              'response-code': number,
              'error-code': number,
              'developer-message': text,
            }),
            work: z.never().optional(),
          }),
        ]),
      ),
    ),
  }),
  resources: envelope({
    group: optional(
      z.array(
        z
          .object({ 'research-resource-summary': optional(z.array(resource)) })
          .refine(
            (group) => Object.hasOwn(group, 'research-resource-summary'),
            'Missing research resource summary envelope.',
          ),
      ),
    ),
  }),
  resourceDetail: envelope({ ...resource.shape, 'put-code': z.number().int().positive().safe() }),
};
