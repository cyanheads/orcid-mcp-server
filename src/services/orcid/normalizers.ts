/**
 * @fileoverview Normalization functions that convert raw ORCID API shapes to
 * typed domain objects. Preserves absence as unknown rather than inventing defaults.
 * Work, funding, research-resource, and peer-review subject titles/venues, translated titles,
 * and work abstracts pass through the `toPlainText` markup boundary; personal names, other names,
 * keywords, researcher URL names, contributor names, source/assertion-origin names, organization
 * name, city, and region, affiliation department and role, search institution names, and the
 * biography have their character references decoded (`decodeEntities`) and keep any tag-shaped
 * text; a DOI has its escaped punctuation decoded (`decodeDoi`); other identifiers, URLs, the
 * deposited citation, the funding description, and its organization-defined type are relayed as
 * deposited. Every activity record and person external identifier carries `sources` — who
 * asserted it — so their normalizers take the record's ORCID iD — the primary iD when a
 * deprecated one was requested — to decide `selfAsserted`.
 * @module services/orcid/normalizers
 */

import { decodeEntities, toPlainText } from './markup-text.js';
import { decodeDoi, normalizeDoi } from './solr-query.js';
import type {
  Affiliation,
  AffiliationSectionType,
  AffiliationSummaryKey,
  AffiliationType,
  BulkWorkResult,
  Contributor,
  DatedDeposit,
  ExpandedSearchResponse,
  ExpandedSearchResult,
  ExternalIdentifier,
  FundingPeriod,
  FundingRecord,
  NormalizedDate,
  OrcidDate,
  Organization,
  PeerReview,
  PersonExternalIdentifier,
  RawAffiliationSection,
  RawAffiliationSummary,
  RawBulkWorksResponse,
  RawExpandedSearchResponse,
  RawExpandedSearchResult,
  RawFundingContributor,
  RawFundingDetail,
  RawFundingGroup,
  RawFundingSummary,
  RawFundingsResponse,
  RawOrcidPathRef,
  RawOrganization,
  RawPeerReviewDetail,
  RawPeerReviewGroup,
  RawPeerReviewsResponse,
  RawPerson,
  RawPersonExternalId,
  RawRecord,
  RawResearchResourceDetail,
  RawResearchResourceGroup,
  RawResearchResourcesResponse,
  RawSource,
  RawTranslatedTitle,
  RawWorkContributor,
  RawWorkDetail,
  RawWorkExternalId,
  RawWorkSummary,
  RawWorksGroup,
  RawWorksResponse,
  ResearchResource,
  ResearchResourceDetail,
  Source,
  TranslatedTitle,
  Work,
  WorkContributor,
  WorkDetail,
} from './types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Prefix ORCID uses on a peer-review group identifier whose value is an ISSN. */
const ISSN_PREFIX = 'issn:';

function normalizeDate(d: OrcidDate | null | undefined): NormalizedDate | undefined {
  if (!d?.year?.value) return;
  const y = d.year.value;
  const m = d.month?.value?.padStart(2, '0');
  const day = d.day?.value?.padStart(2, '0');
  if (m && day) return `${y}-${m}-${day}`;
  if (m) return `${y}-${m}`;
  return y;
}

/**
 * Normalize a work or funding `translated-title`. Cleans markup through `toPlainText` and
 * trims the result (`toPlainText` leaves tag-free edge whitespace untouched). Omitted when
 * absent, blank after cleanup, or identical (case-sensitively) to the cleaned trimmed `title`.
 * Relays trimmed `language-code` as `language` without re-detecting it.
 */
function normalizeTranslatedTitle(
  raw: RawTranslatedTitle | null | undefined,
  cleanedTitle: string | undefined,
): TranslatedTitle | undefined {
  const value = toPlainText(raw?.value)?.trim();
  if (!value) return;
  if (cleanedTitle !== undefined && value === cleanedTitle.trim()) return;
  const language = raw?.['language-code']?.trim();
  return {
    value,
    ...(language && { language }),
  };
}

/** Numeric `YYYY`, `YYYY-MM`, or `YYYY-MM-DD` date key for newest-first work ordering. */
const PUBLICATION_DATE_PATTERN = /^(\d{1,6})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/;

function publicationDateKey(
  date: string | undefined,
): readonly [number, number, number] | undefined {
  const trimmed = date?.trim();
  if (!trimmed) return;
  const match = PUBLICATION_DATE_PATTERN.exec(trimmed);
  if (!match) return;
  return [Number(match[1]), match[2] ? Number(match[2]) : 0, match[3] ? Number(match[3]) : 0];
}

/**
 * Compare two works newest first by `publicationDate`: numeric `(year, month ?? 0, day ?? 0)`
 * descending, undated (missing or unparseable) works last, and `0` on equal dates so
 * `toSorted` preserves upstream tie order.
 */
export function compareWorksNewestFirst(
  a: { readonly publicationDate?: string | undefined },
  b: { readonly publicationDate?: string | undefined },
): number {
  const ka = publicationDateKey(a.publicationDate);
  const kb = publicationDateKey(b.publicationDate);
  if (!ka && !kb) return 0;
  if (!ka) return 1;
  if (!kb) return -1;
  return kb[0] - ka[0] || kb[1] - ka[1] || kb[2] - ka[2];
}

/**
 * Return a new array ordered newest first by `publicationDate`, preserving upstream order on
 * ties (including among undated works, which come last).
 */
export function sortWorksNewestFirst<T extends { readonly publicationDate?: string | undefined }>(
  works: readonly T[],
): T[] {
  return works.toSorted(compareWorksNewestFirst);
}

/** Epoch milliseconds as ISO 8601 UTC. */
const isoDate = (epochMs: number) => new Date(epochMs).toISOString();

function normalizeOrg(raw: RawOrganization | null | undefined): Organization | undefined {
  if (!raw) return;
  const dis = raw['disambiguated-organization'];
  const result: Organization = {};
  if (raw.name) result.name = decodeEntities(raw.name);
  if (raw.address?.city) result.city = decodeEntities(raw.address.city);
  if (raw.address?.region) result.region = decodeEntities(raw.address.region);
  if (raw.address?.country) result.country = raw.address.country;
  if (dis?.['disambiguated-organization-identifier']) {
    result.disambiguatedId = dis['disambiguated-organization-identifier'];
  }
  if (dis?.['disambiguation-source']) {
    result.disambiguationSource = dis['disambiguation-source'];
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/** Identifier type of a DOI. */
const DOI_TYPE = 'doi';

/**
 * One deposited identifier. A DOI's escaped punctuation (`&lt;`, `%3C`, `10.1177%2F…`) is
 * decoded, since the stored spelling is not a valid DOI; every other value, and every URL, is
 * as deposited.
 */
function normalizeExternalId(raw: RawWorkExternalId): ExternalIdentifier | undefined {
  const type = raw['external-id-type'];
  const value = raw['external-id-value'];
  if (!type || !value) return;
  return {
    type,
    value: type === DOI_TYPE ? decodeDoi(value) : value,
    ...(raw['external-id-url']?.value && { url: raw['external-id-url'].value }),
    ...(raw['external-id-relationship'] && { relationship: raw['external-id-relationship'] }),
  };
}

function normalizeExternalIds(raw: RawWorkExternalId[] | undefined): ExternalIdentifier[] {
  if (!raw?.length) return [];
  return raw.map(normalizeExternalId).filter((id): id is ExternalIdentifier => id !== undefined);
}

function normalizePersonExternalIds(
  raw: RawPersonExternalId[] | undefined,
  orcidId: string,
): PersonExternalIdentifier[] {
  if (!raw?.length) return [];
  return raw.flatMap((entry) => {
    const id = normalizeExternalId(entry);
    if (!id) return [];
    return [{ ...id, sources: normalizeSources([entry], orcidId) }];
  });
}

/**
 * The names ORCID writes over a record it deactivates. Reactivating the record keeps them unless
 * a new name is supplied, so a record ORCID serves can still carry them, and the items that
 * record asserted carry both joined as their source name.
 */
const PLACEHOLDER_GIVEN_NAMES = 'Given Names Deactivated';
const PLACEHOLDER_FAMILY_NAME = 'Family Name Deactivated';
const PLACEHOLDER_FULL_NAME = `${PLACEHOLDER_GIVEN_NAMES} ${PLACEHOLDER_FAMILY_NAME}`;

/** A source or origin name, decoded, absent when it is ORCID's joined deactivation placeholder. */
function partyName(value: string | null | undefined): string | undefined {
  if (!value) return;
  const decoded = decodeEntities(value);
  return decoded.trim() !== PLACEHOLDER_FULL_NAME ? decoded : undefined;
}

/**
 * Who asserted an item, and whether that party is the record's iD. The asserting party is
 * the assertion origin when one is recorded, otherwise the source. Only an `-orcid` reference
 * can be the researcher: a member client's path can share the iD format (Crossref's does).
 * A name that is ORCID's deactivation placeholder is left out, as no name.
 */
function normalizeSource(raw: RawSource, orcidId: string): Source {
  const hasOrigin = Boolean(raw['assertion-origin-orcid'] || raw['assertion-origin-client-id']);
  const assertingOrcid = hasOrigin
    ? raw['assertion-origin-orcid']?.path
    : raw['source-orcid']?.path;
  const name = partyName(raw['source-name']?.value);
  const assertionOriginName = partyName(raw['assertion-origin-name']?.value);
  return {
    ...(name && { name }),
    ...(assertionOriginName && { assertionOriginName }),
    selfAsserted: assertingOrcid !== undefined && assertingOrcid === orcidId,
  };
}

/** Identity of an asserting party: its source reference plus its assertion-origin reference. */
function sourceKey(raw: RawSource): string {
  const ref = (kind: string, r: RawOrcidPathRef | null | undefined) =>
    r?.path ? `${kind}:${r.path}` : undefined;
  return JSON.stringify([
    ref('orcid', raw['source-orcid']) ?? ref('client', raw['source-client-id']),
    ref('orcid', raw['assertion-origin-orcid']) ?? ref('client', raw['assertion-origin-client-id']),
  ]);
}

/**
 * The sources of one record's summaries in summary order, each asserting party once. A
 * summary with no `source` block contributes none.
 */
function normalizeSources(
  summaries: ReadonlyArray<{ source?: RawSource | null | undefined }>,
  orcidId: string,
): Source[] {
  const seen = new Set<string>();
  return summaries.flatMap(({ source }) => {
    if (!source) return [];
    const key = sourceKey(source);
    if (seen.has(key)) return [];
    seen.add(key);
    return [normalizeSource(source, orcidId)];
  });
}

/**
 * Every public deposit of one group in the order given, so the preferred one comes first, or
 * undefined when the group holds fewer than two. Unlike {@link normalizeSources}, a source that
 * deposited twice is listed twice: each entry is a put-code to fetch. A work summary records no
 * dates, so its deposits carry none.
 */
function groupDeposits(
  summaries: ReadonlyArray<
    Pick<RawFundingSummary, 'put-code' | 'start-date' | 'end-date' | 'source'>
  >,
  orcidId: string,
): DatedDeposit[] | undefined {
  const deposits = summaries.flatMap((s): DatedDeposit[] => {
    if (s['put-code'] == null) return [];
    const startDate = normalizeDate(s['start-date']);
    const endDate = normalizeDate(s['end-date']);
    return [
      {
        putCode: s['put-code'],
        ...(startDate && { startDate }),
        ...(endDate && { endDate }),
        ...(s.source && { source: normalizeSource(s.source, orcidId) }),
      },
    ];
  });
  return deposits.length >= 2 ? deposits : undefined;
}

/** Identifier type whose value is local to the source that issued it. */
const SOURCE_WORK_ID = 'source-work-id';

/**
 * The bare lowercase DOI in ORCID's normalized value, decoded, or `''` when ORCID sent none.
 * ORCID decodes character references there but keeps percent escapes, sends nothing for a value
 * it cannot parse (`10.1177%2F…`), and ends the value at an ampersand.
 */
function orcidDoiKey(raw: RawWorkExternalId): string {
  const normalized = raw['external-id-normalized']?.value?.trim();
  return normalized ? normalizeDoi(normalized) : '';
}

/**
 * Identity of an external identifier for de-duplication: type, relationship, and ORCID's
 * normalized value (the trimmed raw value when absent). The normalized value folds the
 * spellings sources disagree on — DOI case, a `PMC` prefix. A DOI's is decoded too, so its
 * escapings (`&lt;`, `%3C`) are one identifier.
 */
function externalIdKey(raw: RawWorkExternalId): string {
  const value =
    raw['external-id-type'] === DOI_TYPE
      ? orcidDoiKey(raw) || normalizeDoi(raw['external-id-value'] ?? '')
      : raw['external-id-normalized']?.value || raw['external-id-value']?.trim();
  return JSON.stringify([raw['external-id-type'], raw['external-id-relationship'], value]);
}

/**
 * Identity of an identifier within one summary's own list: {@link externalIdKey}, except that a
 * DOI is keyed by its whole decoded deposit. ORCID's normalized value ends at an ampersand, so it
 * would merge two DOIs that differ only after one.
 */
function ownExternalIdKey(raw: RawWorkExternalId): string {
  if (raw['external-id-type'] !== DOI_TYPE) return externalIdKey(raw);
  const value = normalizeDoi(raw['external-id-value'] ?? '');
  return JSON.stringify([DOI_TYPE, raw['external-id-relationship'], value]);
}

/**
 * A work group's identifiers: the representative summary's own list in upstream order, each
 * identifier once ({@link ownExternalIdKey}), then each group-level identifier whose
 * {@link externalIdKey} no earlier entry has, in group order. A group-level `source-work-id` is
 * skipped — detached from its source it would read as the representative's own.
 */
function workGroupExternalIds(
  group: RawWorksGroup,
  representative: RawWorkSummary,
): RawWorkExternalId[] {
  const ownIds = representative['external-ids']?.['external-id'] ?? [];
  const ownKeys = new Set<string>();
  const own = ownIds.filter((id) => {
    const key = ownExternalIdKey(id);
    if (ownKeys.has(key)) return false;
    ownKeys.add(key);
    return true;
  });
  const seen = new Set(ownIds.map(externalIdKey));
  const added = (group['external-ids']?.['external-id'] ?? []).filter((id) => {
    const key = externalIdKey(id);
    if (id['external-id-type'] === SOURCE_WORK_ID || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return [...own, ...added];
}

/** Only these endpoints resolve merged, missing and withheld records even on an empty section. */
export function checksRecord(type: AffiliationSectionType): boolean {
  return type === 'employment' || type === 'education';
}

/** Canonical order of all seven ORCID affiliation sections. */
const ALL_AFFILIATION_TYPES: readonly AffiliationSectionType[] = [
  'employment',
  'education',
  'invited-positions',
  'distinctions',
  'memberships',
  'qualifications',
  'services',
];

/** Requested section type → ORCID section endpoint path segment. */
export const AFFILIATION_SECTION_PATHS: Record<AffiliationSectionType, string> = {
  employment: 'employments',
  education: 'educations',
  'invited-positions': 'invited-positions',
  distinctions: 'distinctions',
  memberships: 'memberships',
  qualifications: 'qualifications',
  services: 'services',
};

/** Requested section type → the singular key each summary is wrapped under. */
export const AFFILIATION_SUMMARY_KEYS: Record<AffiliationSectionType, AffiliationSummaryKey> = {
  employment: 'employment-summary',
  education: 'education-summary',
  'invited-positions': 'invited-position-summary',
  distinctions: 'distinction-summary',
  memberships: 'membership-summary',
  qualifications: 'qualification-summary',
  services: 'service-summary',
};

/**
 * Resolve caller affiliation selectors to unique section types: `'all'` expands once to all seven
 * sections in canonical order; explicit selectors deduplicate in first-occurrence order.
 */
export function resolveAffiliationTypes(
  types: readonly AffiliationType[],
): AffiliationSectionType[] {
  return types.includes('all')
    ? [...ALL_AFFILIATION_TYPES]
    : [...new Set(types as readonly AffiliationSectionType[])];
}

function normalizeSummary(raw: RawAffiliationSummary, type: string, orcidId: string): Affiliation {
  const org = normalizeOrg(raw.organization);
  const aff: Affiliation = {
    type,
    externalIds: normalizeExternalIds(raw['external-ids']?.['external-id']),
    sources: normalizeSources([raw], orcidId),
  };
  if (org) aff.organization = org;
  if (raw['department-name']) aff.department = decodeEntities(raw['department-name']);
  if (raw['role-title']) aff.role = decodeEntities(raw['role-title']);
  const start = normalizeDate(raw['start-date']);
  if (start) aff.startDate = start;
  const end = normalizeDate(raw['end-date']);
  if (end) aff.endDate = end;
  if (raw.url?.value) aff.url = raw.url.value;
  const modified = raw['last-modified-date']?.value;
  if (modified !== undefined) aff.lastModifiedDate = isoDate(modified);
  return aff;
}

// ---------------------------------------------------------------------------
// Normalization functions (exported)
// ---------------------------------------------------------------------------

/**
 * Whether a given and family name are exactly ORCID's deactivation placeholder, surrounding
 * whitespace aside. One of the two alone, or either inside a longer name, is a real name.
 */
function isDeactivationPlaceholder(
  givenNames: string | null | undefined,
  familyName: string | null | undefined,
): boolean {
  return (
    givenNames?.trim() === PLACEHOLDER_GIVEN_NAMES && familyName?.trim() === PLACEHOLDER_FAMILY_NAME
  );
}

/** Normalized person fields returned from /person endpoint. */
export type NormalizedPerson = {
  givenNames?: string;
  familyName?: string;
  /** Set when both names were ORCID's deactivation placeholder; neither is then present. */
  namePlaceholder?: true;
  creditName?: string;
  /** Other names in upstream order; entries blank after trimming dropped. */
  otherNames: string[];
  biography?: string;
  keywords: string[];
  researcherUrls: Array<{ name?: string; url: string }>;
  externalIdentifiers: PersonExternalIdentifier[];
  /** `primary` and `verified` exactly as published; each key is absent when ORCID omits it. */
  emails: Array<{ email: string; primary?: boolean; verified?: boolean }>;
  countries: string[];
};

export function normalizePerson(raw: RawPerson, orcidId: string): NormalizedPerson {
  const name = raw.name;
  const result: NormalizedPerson = {
    otherNames: [],
    keywords: [],
    researcherUrls: [],
    externalIdentifiers: [],
    emails: [],
    countries: [],
  };

  const rawGiven = name?.['given-names']?.value;
  const rawFamily = name?.['family-name']?.value;
  const givenNames = rawGiven ? decodeEntities(rawGiven) : undefined;
  const familyName = rawFamily ? decodeEntities(rawFamily) : undefined;
  if (isDeactivationPlaceholder(givenNames, familyName)) {
    result.namePlaceholder = true;
  } else {
    if (givenNames) result.givenNames = givenNames;
    if (familyName) result.familyName = familyName;
  }
  const creditName = name?.['credit-name']?.value;
  if (creditName) result.creditName = decodeEntities(creditName);
  // Decoded before trimming, so a biography of nothing but `&nbsp;` is blank too.
  const biography = raw.biography?.content && decodeEntities(raw.biography.content).trim();
  if (biography) result.biography = biography;

  // Decoded before the blank check, so an entry of nothing but `&nbsp;` drops too;
  // every other entry keeps its decoded text verbatim.
  const nonBlank = (values: (string | undefined)[] | undefined) =>
    (values ?? []).flatMap((value) => {
      if (!value) return [];
      const decoded = decodeEntities(value);
      return decoded.trim() ? [decoded] : [];
    });
  result.otherNames = nonBlank(raw['other-names']?.['other-name']?.map((n) => n.content));
  result.keywords = nonBlank(raw.keywords?.keyword?.map((k) => k.content));

  result.researcherUrls =
    raw['researcher-urls']?.['researcher-url']?.flatMap((u) => {
      const url = u.url?.value;
      if (!url) return [];
      const entry: { name?: string; url: string } = { url };
      if (u['url-name']) entry.name = decodeEntities(u['url-name']);
      return [entry];
    }) ?? [];

  result.externalIdentifiers = normalizePersonExternalIds(
    raw['external-identifiers']?.['external-identifier'],
    orcidId,
  );

  result.emails =
    raw.emails?.email?.flatMap((e) => {
      if (!e.email) return [];
      const entry: NormalizedPerson['emails'][number] = { email: e.email };
      if (typeof e.primary === 'boolean') entry.primary = e.primary;
      if (typeof e.verified === 'boolean') entry.verified = e.verified;
      return [entry];
    }) ?? [];

  result.countries =
    raw.addresses?.address?.flatMap((a) => {
      const c = a.country?.value;
      return c ? [c] : [];
    }) ?? [];

  return result;
}

/** Trust signals from a record's `history`, each present only when ORCID published it. */
export type RecordHistory = {
  /** `submission-date`: when the record was created, ISO 8601 UTC. */
  createdDate?: string;
  /** As published: `API`, `DIRECT`, `MEMBER_REFERRED`, `WEBSITE`. */
  creationMethod?: string;
  claimed?: boolean;
  /** Whether any address on the record is verified, private addresses included. */
  verifiedEmail?: boolean;
  /** Whether the record's primary address is verified, public or not. */
  verifiedPrimaryEmail?: boolean;
  lastModifiedDate?: string;
};

/** The person section and history `/record` carries; `history` is absent when it has none. */
export type NormalizedRecord = { person: NormalizedPerson; history?: RecordHistory };

export function normalizeRecord(raw: RawRecord, orcidId: string): NormalizedRecord {
  const record: NormalizedRecord = { person: normalizePerson(raw.person ?? {}, orcidId) };
  const h = raw.history;
  if (!h) return record;
  const history: RecordHistory = {};
  const created = h['submission-date']?.value;
  if (created !== undefined) history.createdDate = isoDate(created);
  if (h['creation-method']) history.creationMethod = h['creation-method'];
  if (h.claimed !== undefined) history.claimed = h.claimed;
  if (h['verified-email'] !== undefined) history.verifiedEmail = h['verified-email'];
  if (h['verified-primary-email'] !== undefined)
    history.verifiedPrimaryEmail = h['verified-primary-email'];
  const modified = h['last-modified-date']?.value;
  if (modified !== undefined) history.lastModifiedDate = isoDate(modified);
  record.history = history;
  return record;
}

/**
 * Bare lowercase DOI keys, escaped punctuation decoded, for every `type === 'doi'` entry in a
 * work group's identifier union (any relationship): the key of ORCID's
 * `external-id-normalized.value` and the key of the deposited value. The two differ where ORCID
 * could not parse the value or cut it short, so the `dois` filter finds the DOI the work lists.
 */
function workNormalizedDois(rawIds: RawWorkExternalId[]): string[] {
  const keys = new Set<string>();
  for (const id of rawIds) {
    if (id['external-id-type'] !== DOI_TYPE || !id['external-id-value']) continue;
    for (const key of [orcidDoiKey(id), normalizeDoi(id['external-id-value'])]) {
      if (key) keys.add(key);
    }
  }
  return [...keys];
}

/**
 * Most recent `last-modified-date.value` (epoch ms) across a work group and all of its
 * `work-summary[]` deposits, as ISO 8601 UTC. Reads both levels rather than `work-summary[0]`
 * alone because a non-preferred deposit is frequently newer than the preferred summary.
 */
function workGroupLastModifiedDate(
  group: RawWorksGroup,
  summaries: RawWorkSummary[],
): string | undefined {
  let maxMs: number | undefined;
  const groupMs = group['last-modified-date']?.value;
  if (typeof groupMs === 'number' && Number.isFinite(groupMs)) {
    maxMs = groupMs;
  }
  for (const s of summaries) {
    const ms = s['last-modified-date']?.value;
    if (typeof ms === 'number' && Number.isFinite(ms) && (maxMs === undefined || ms > maxMs)) {
      maxMs = ms;
    }
  }
  return maxMs === undefined ? undefined : isoDate(maxMs);
}

function normalizeWorkSummary(
  raw: RawWorkSummary,
  rawIds: RawWorkExternalId[],
  sources: Source[],
  lastModifiedDate: string | undefined,
): Work {
  const work: Work = {
    externalIds: normalizeExternalIds(rawIds),
    normalizedDois: workNormalizedDois(rawIds),
    sources,
  };
  if (raw['put-code'] != null) work.putCode = raw['put-code'];
  const title = toPlainText(raw.title?.title?.value);
  if (title) work.title = title;
  const translatedTitle = normalizeTranslatedTitle(raw.title?.['translated-title'], title);
  if (translatedTitle) work.translatedTitle = translatedTitle;
  if (raw.type) work.workType = raw.type;
  const pubDate = normalizeDate(raw['publication-date']);
  if (pubDate) work.publicationDate = pubDate;
  if (lastModifiedDate) work.lastModifiedDate = lastModifiedDate;
  const journalTitle = toPlainText(raw['journal-title']?.value);
  if (journalTitle) work.journalTitle = journalTitle;
  if (raw.url?.value) work.url = raw.url.value;
  return work;
}

/**
 * One record per ORCID work group, built from `work-summary[0]` — ORCID sorts each group
 * so its preferred version comes first — carrying the identifiers, sources, deposits, and
 * latest `lastModifiedDate` of the whole group. `orcidId` is the record's iD, which
 * `selfAsserted` compares against.
 */
export function normalizeWorks(raw: RawWorksResponse, orcidId: string): Work[] {
  return (raw.group ?? []).flatMap((g: RawWorksGroup) => {
    const summaries = g['work-summary'] ?? [];
    const preferred = summaries[0];
    if (!preferred) return [];
    const work = normalizeWorkSummary(
      preferred,
      workGroupExternalIds(g, preferred),
      normalizeSources(summaries, orcidId),
      workGroupLastModifiedDate(g, summaries),
    );
    const deposits = groupDeposits(summaries, orcidId);
    if (deposits) work.deposits = deposits;
    return [work];
  });
}

/**
 * Normalize one ORCID affiliation section response (`/employments`, `/educations`, etc.).
 * Unwraps each `summaries[]` entry from its singular-type key (`{ "employment-summary": ... }`).
 */
export function normalizeAffiliationSection(
  raw: RawAffiliationSection,
  type: AffiliationSectionType,
  orcidId: string,
): Affiliation[] {
  const key = AFFILIATION_SUMMARY_KEYS[type];
  return raw['affiliation-group'].flatMap((group) =>
    (group.summaries ?? []).flatMap((entry) => {
      const summary = entry[key];
      return summary ? [normalizeSummary(summary, type, orcidId)] : [];
    }),
  );
}

function normalizeFundingSummary(raw: RawFundingSummary, sources: Source[]): FundingRecord {
  const funder = normalizeOrg(raw.organization);
  const externalIds = normalizeExternalIds(raw['external-ids']?.['external-id']);
  const grantNumbers = externalIds.filter((id) => id.type === 'grant_number').map((id) => id.value);
  const record: FundingRecord = { grantNumbers, externalIds, sources };
  if (raw['put-code'] !== undefined) record.putCode = raw['put-code'];
  const title = toPlainText(raw.title?.title?.value);
  if (title) record.title = title;
  const translatedTitle = normalizeTranslatedTitle(raw.title?.['translated-title'], title);
  if (translatedTitle) record.translatedTitle = translatedTitle;
  if (raw.type) record.type = raw.type;
  if (funder) record.funder = funder;
  const startDate = normalizeDate(raw['start-date']);
  if (startDate) record.startDate = startDate;
  const endDate = normalizeDate(raw['end-date']);
  if (endDate) record.endDate = endDate;
  if (raw.url?.value) record.url = raw.url.value;
  return record;
}

/**
 * Normalize one deposit without inheriting other deposits' sources or periods. Its
 * contributors are kept whole and in upstream order, `[]` when none was deposited.
 */
export function normalizeFundingDetail(raw: RawFundingDetail, orcidId: string): FundingRecord {
  const record = normalizeFundingSummary(raw, normalizeSources([raw], orcidId));
  if (raw['short-description'] != null) record.description = raw['short-description'];
  if (raw.amount) {
    const amount: NonNullable<FundingRecord['amount']> = {};
    if (raw.amount.value !== undefined) amount.value = raw.amount.value;
    if (raw.amount['currency-code'] !== undefined) amount.currency = raw.amount['currency-code'];
    if (Object.keys(amount).length) record.amount = amount;
  }
  record.contributors = (raw.contributors?.contributor ?? []).map(normalizeContributor);
  const subtype = raw['organization-defined-type']?.value;
  if (subtype) record.organizationDefinedType = subtype;
  return record;
}

/**
 * Every distinct dated period across a funding group's versions, ordered by start date
 * (a period with no start last), or undefined when fewer than two are distinct. A version
 * with neither date contributes none. One grant number can cover distinct award periods,
 * so differing versions stay visible rather than collapsing into a span none recorded.
 */
function fundingPeriods(summaries: RawFundingSummary[]): FundingPeriod[] | undefined {
  const distinct = new Map<string, FundingPeriod>();
  for (const s of summaries) {
    const startDate = normalizeDate(s['start-date']);
    const endDate = normalizeDate(s['end-date']);
    if (!startDate && !endDate) continue;
    distinct.set(JSON.stringify([startDate, endDate]), {
      ...(startDate && { startDate }),
      ...(endDate && { endDate }),
    });
  }
  if (distinct.size < 2) return;
  const startKey = (p: FundingPeriod) => p.startDate ?? '￿';
  return [...distinct.values()].sort((a, b) =>
    startKey(a) < startKey(b) ? -1 : startKey(a) > startKey(b) ? 1 : 0,
  );
}

/**
 * Orders a funding group's deposits: highest `display-index` first, ties by lowest put-code.
 * `/works` already breaks ties that way. `/fundings` returns tied deposits in an order that
 * changes between responses, which without this would change the group's preferred deposit.
 */
function byPreference(a: RawFundingSummary, b: RawFundingSummary): number {
  return (
    Number(b['display-index'] ?? 0) - Number(a['display-index'] ?? 0) ||
    (a['put-code'] ?? Infinity) - (b['put-code'] ?? Infinity)
  );
}

/**
 * One record per ORCID funding group, built from its preferred version with the sources of
 * every version, plus `periods` when the versions record distinct award periods and `deposits`
 * when there are two or more. `orcidId` is the record's iD, which `selfAsserted` compares
 * against.
 */
export function normalizeFundings(raw: RawFundingsResponse, orcidId: string): FundingRecord[] {
  return (raw.group ?? []).flatMap((g: RawFundingGroup) => {
    const summaries = (g['funding-summary'] ?? []).toSorted(byPreference);
    const preferred = summaries[0];
    if (!preferred) return [];
    const record = normalizeFundingSummary(preferred, normalizeSources(summaries, orcidId));
    const periods = fundingPeriods(summaries);
    if (periods) record.periods = periods;
    const deposits = groupDeposits(summaries, orcidId);
    if (deposits) record.deposits = deposits;
    return [record];
  });
}

/** Extract the ISSN from a peer-review group identifier when it uses the `issn:` prefix. */
function peerReviewIssn(groupId: string | undefined): string | undefined {
  if (!groupId?.startsWith(ISSN_PREFIX)) return;
  const issn = groupId.slice(ISSN_PREFIX.length);
  return issn || undefined;
}

/** Normalize the fields shared between peer-review summaries and single-record detail responses. */
function normalizePeerReviewBase(
  raw: Pick<
    RawPeerReviewDetail,
    | 'put-code'
    | 'reviewer-role'
    | 'review-type'
    | 'review-group-id'
    | 'review-url'
    | 'convening-organization'
    | 'source'
  >,
  options: {
    completionDate: OrcidDate | null | undefined;
    externalIds: RawWorkExternalId[] | undefined;
    fallbackGroupId?: string | undefined;
    orcidId: string;
  },
): PeerReview {
  const org = normalizeOrg(raw['convening-organization']);
  const groupId = raw['review-group-id'] || options.fallbackGroupId;
  const groupIssn = peerReviewIssn(groupId);
  const review: PeerReview = {
    externalIds: normalizeExternalIds(options.externalIds),
    sources: normalizeSources([raw], options.orcidId),
  };
  if (raw['put-code'] !== undefined) review.putCode = raw['put-code'];
  if (raw['reviewer-role']) review.reviewerRole = raw['reviewer-role'];
  if (raw['review-type']) review.reviewType = raw['review-type'];
  const completionDate = normalizeDate(options.completionDate);
  if (completionDate) review.completionDate = completionDate;
  if (org) review.conveningOrganization = org;
  if (raw['review-url']?.value) review.reviewUrl = raw['review-url'].value;
  if (groupId) review.groupId = groupId;
  if (groupIssn) review.groupIssn = groupIssn;
  return review;
}

export function normalizePeerReviews(raw: RawPeerReviewsResponse, orcidId: string): PeerReview[] {
  return (raw.group ?? []).flatMap((g: RawPeerReviewGroup) => {
    // Fallback for legacy fixtures that carry only the group-level external ID without a
    // summary-level `review-group-id`. Prefer an `issn:` entry when present, falling back to
    // the first non-empty group external ID (e.g. `orcid-generated:`, `fundref:`, `publons:`).
    const groupExtIds = g['external-ids']?.['external-id'];
    const fallbackGroupId = (groupExtIds?.find((id) =>
      id['external-id-value']?.startsWith(ISSN_PREFIX),
    ) ?? groupExtIds?.find((id) => Boolean(id['external-id-value'])))?.['external-id-value'];

    return (g['peer-review-group'] ?? []).flatMap((prg) =>
      (prg['peer-review-summary'] ?? []).map((s) =>
        normalizePeerReviewBase(s, {
          completionDate: s['completion-date'],
          externalIds: s['external-ids']?.['external-id'],
          fallbackGroupId,
          orcidId,
        }),
      ),
    );
  });
}

/**
 * Normalize one deposited peer review from `/peer-review/{put_code}`.
 * Upstream detail records use `review-identifiers` and `review-completion-date` instead of
 * the summary keys `external-ids` and `completion-date`, and populate `subject-*` only for
 * open reviews (omitted on blind reviews).
 */
export function normalizePeerReviewDetail(raw: RawPeerReviewDetail, orcidId: string): PeerReview {
  const review = normalizePeerReviewBase(raw, {
    completionDate: raw['review-completion-date'],
    externalIds: raw['review-identifiers']?.['external-id'],
    orcidId,
  });
  const subjectName = toPlainText(raw['subject-name']?.title?.value);
  if (subjectName) review.subjectName = subjectName;
  if (raw['subject-type']) review.subjectType = raw['subject-type'];
  const subjectContainerName = toPlainText(raw['subject-container-name']?.value);
  if (subjectContainerName) review.subjectContainerName = subjectContainerName;
  const subjectExternalId = raw['subject-external-identifier']
    ? normalizeExternalId(raw['subject-external-identifier'])
    : undefined;
  if (subjectExternalId) review.subjectExternalId = subjectExternalId;
  if (raw['subject-url']?.value) review.subjectUrl = raw['subject-url'].value;
  return review;
}

export function normalizeExpandedSearch(raw: RawExpandedSearchResponse): ExpandedSearchResponse {
  const results: ExpandedSearchResult[] = (raw['expanded-result'] ?? []).flatMap(
    (r: RawExpandedSearchResult) => {
      const orcidId = r['orcid-id'];
      if (!orcidId) return [];
      const result: ExpandedSearchResult = {
        orcidId,
        otherNames: (r['other-name'] ?? []).map((n) => decodeEntities(n)),
        emails: r.email ?? [],
        // Decoding can make two listed spellings one name; keep its first occurrence.
        institutionNames: [...new Set((r['institution-name'] ?? []).map((n) => decodeEntities(n)))],
      };
      const givenNames = r['given-names'] ? decodeEntities(r['given-names']) : undefined;
      const familyNames = r['family-names'] ? decodeEntities(r['family-names']) : undefined;
      if (isDeactivationPlaceholder(givenNames, familyNames)) {
        result.namePlaceholder = true;
      } else {
        if (givenNames) result.givenNames = givenNames;
        if (familyNames) result.familyNames = familyNames;
      }
      if (r['credit-name']) result.creditName = decodeEntities(r['credit-name']);
      return [result];
    },
  );
  return { results, numFound: raw['num-found'] ?? 0 };
}

/** One work or funding contributor with the fields it carries; an entry carrying none is `{}`. */
function normalizeContributor(raw: RawFundingContributor): Contributor {
  const contributor: Contributor = {};
  const name = raw['credit-name']?.value;
  if (name) contributor.name = decodeEntities(name);
  const orcidPath = raw['contributor-orcid']?.path;
  if (orcidPath) contributor.orcidId = orcidPath;
  const role = raw['contributor-attributes']?.['contributor-role'];
  if (role) contributor.role = role;
  return contributor;
}

function normalizeWorkContributor(raw: RawWorkContributor): WorkContributor {
  const contributor: WorkContributor = normalizeContributor(raw);
  const sequence = raw['contributor-attributes']?.['contributor-sequence'];
  if (sequence) contributor.sequence = sequence;
  return contributor;
}

export function normalizeWorkDetail(raw: RawWorkDetail, orcidId: string): WorkDetail {
  const externalIds = normalizeExternalIds(raw['external-ids']?.['external-id']);
  const contributors = (raw.contributors?.contributor ?? []).map(normalizeWorkContributor);
  const detail: WorkDetail = {
    putCode: raw['put-code'] ?? 0,
    externalIds,
    contributors,
    sources: normalizeSources([raw], orcidId),
  };
  const titleVal = toPlainText(raw.title?.title?.value);
  if (titleVal) detail.title = titleVal;
  const translatedTitle = normalizeTranslatedTitle(raw.title?.['translated-title'], titleVal);
  if (translatedTitle) detail.translatedTitle = translatedTitle;
  const subtitleVal = toPlainText(raw.title?.subtitle?.value);
  if (subtitleVal) detail.subtitle = subtitleVal;
  if (raw.type) detail.workType = raw.type;
  const pubDate = normalizeDate(raw['publication-date'] ?? undefined);
  if (pubDate) detail.publicationDate = pubDate;
  const journalTitle = toPlainText(raw['journal-title']?.value);
  if (journalTitle) detail.journalTitle = journalTitle;
  const abstract = toPlainText(raw['short-description']?.trim());
  if (abstract) detail.abstract = abstract;
  const citationType = raw.citation?.['citation-type'];
  const citationValue = raw.citation?.['citation-value'];
  if (citationType && citationValue) detail.citation = { type: citationType, value: citationValue };
  const urlVal = raw.url?.value;
  if (urlVal) detail.url = urlVal;
  if (raw['language-code']) detail.languageCode = raw['language-code'];
  return detail;
}

/**
 * Extract the failing put-code from a bulk-error developer message.
 * The live bulk endpoint never populates a `put-code` field for the invalid-put-code
 * error class — the failing code appears only inside the validation text
 * (e.g. `'999999999' is not a valid put code`). Returns the code only on a single
 * unambiguous match; messages with no embedded code (access denied, generic 4xx)
 * leave it undefined.
 */
function extractInvalidPutCode(message: string): number | undefined {
  const matches = [...message.matchAll(/'(\d+)' is not a valid put code/g)];
  const captured = matches.length === 1 ? matches[0]?.[1] : undefined;
  return captured === undefined ? undefined : Number(captured);
}

/**
 * Normalize the bulk works endpoint response.
 * Each entry is either a `work` (full detail) or an `error` (not-found or access denied).
 * Error entries are surfaced as BulkWorkResult errors rather than failing the whole call.
 */
export function normalizeBulkWorks(raw: RawBulkWorksResponse, orcidId: string): BulkWorkResult[] {
  return (raw.bulk ?? []).map((entry): BulkWorkResult => {
    if (entry.error) {
      const msg =
        entry.error['developer-message'] ??
        `ORCID error code ${entry.error['error-code'] ?? entry.error['response-code'] ?? 'unknown'}`;
      // The upstream `put-code` field is authoritative when present, but the live API
      // omits it for the invalid-put-code class — fall back to extracting from `msg`.
      const putCode = entry.error['put-code'] ?? extractInvalidPutCode(msg);
      return { type: 'error', ...(putCode !== undefined && { putCode }), message: msg };
    }
    return { type: 'work', detail: normalizeWorkDetail(entry.work, orcidId) };
  });
}

export function normalizeResearchResources(
  raw: RawResearchResourcesResponse,
  orcidId: string,
): ResearchResource[] {
  return (raw.group ?? []).flatMap((g: RawResearchResourceGroup) =>
    (g['research-resource-summary'] ?? []).flatMap((s): ResearchResource[] => {
      const putCode = s['put-code'];
      if (!putCode) return [];
      const resource: ResearchResource = {
        putCode,
        externalIds: [],
        proposalHosts: (s.proposal?.hosts?.organization ?? []).map(
          (org) => normalizeOrg(org) ?? {},
        ),
        sources: normalizeSources([s], orcidId),
      };
      const titleVal = toPlainText(s.proposal?.title?.title?.value);
      if (titleVal) resource.title = titleVal;
      const firstOrg = s.proposal?.hosts?.organization?.[0];
      const hostOrg = normalizeOrg(firstOrg);
      if (hostOrg) resource.hostOrganization = hostOrg;
      const rawIds = s.proposal?.['external-ids']?.['external-id'];
      resource.externalIds = normalizeExternalIds(rawIds);
      const startDate = normalizeDate(s.proposal?.['start-date'] ?? undefined);
      if (startDate) resource.startDate = startDate;
      const endDate = normalizeDate(s.proposal?.['end-date'] ?? undefined);
      if (endDate) resource.endDate = endDate;
      const urlVal = s.proposal?.url?.value;
      if (urlVal) resource.url = urlVal;
      return [resource];
    }),
  );
}

/** Normalize one detail record using the same proposal and provenance boundary as summaries. */
export function normalizeResearchResourceDetail(
  raw: RawResearchResourceDetail,
  orcidId: string,
): ResearchResourceDetail {
  const resource = normalizeResearchResources(
    { group: [{ 'research-resource-summary': [raw] }] },
    orcidId,
  )[0];
  if (!resource) throw new Error('ORCID research-resource detail has no put-code.');
  return {
    ...resource,
    items: (raw['resource-item'] ?? []).map((item) => {
      const name = toPlainText(item['resource-name']);
      return {
        ...(name && { name }),
        ...(item['resource-type'] && { type: item['resource-type'] }),
        hosts: (item.hosts?.organization ?? []).map((org) => normalizeOrg(org) ?? {}),
        externalIds: normalizeExternalIds(item['external-ids']?.['external-id']),
        ...(item.url?.value && { url: item.url.value }),
      };
    }),
  };
}
