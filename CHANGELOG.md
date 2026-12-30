# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.4.10](changelog/0.4.x/0.4.10.md) — 2026-12-29

The resolver finds more authors by surname and credit name. Affiliations now page by default, and peer review summaries count matches across the full selection.

## [0.4.9](changelog/0.4.x/0.4.9.md) — 2026-12-29

Fixes titled, colliding, and run-together bylines and PMID/DOI matching; adds affiliation_status, peer-review ISSN filtering, profile external-ID sources, works modified_since and typeCounts, the orcid alias, and Bun 1.5.0.

## [0.4.8](changelog/0.4.x/0.4.8.md) — 2026-12-23

Pure-CJK, hyphenated, and entity-encoded name search; one-surname byline and comma-suffix resolver fixes; per-section affiliation fetches, translated titles, newest-first works, search inputAliases, and credentialed deep paging past offset 10,000.

## [0.4.7](changelog/0.4.x/0.4.7.md) — 2026-12-21

A typed PhD, Prof., or Jr. is searched and ranked in every spelling records hold it in; "Smith, Jr" searches the exact phrase "Smith Jr" does; the resolver notice names every search that left spellings out. Optional ORCID_CLIENT_ID and ORCID_CLIENT_SECRET raise the daily quota.

## [0.4.6](changelog/0.4.x/0.4.6.md) — 2026-12-17

Unaccented names, affiliations, and keywords reach accented records; resolver names ignore Jr., PhD, and Dr.; entity-encoded markup is stripped from titles; a DOI with %2F is accepted; an over-long search fails as query_failed.

## [0.4.5](changelog/0.4.x/0.4.5.md) — 2026-12-16

Matches names, institutions, keywords, and DOIs in the spellings ORCID stores, finds records whose names carry a middle name or initial, reports locked and deactivated records, decodes character references, and pages funding and dates affiliations.

## [0.4.4](changelog/0.4.x/0.4.4.md) — 2026-12-16

Lists every deposit behind a work or funding group, adds a grant_number filter to orcid_get_funding, accepts 1,000 DOIs per call, and fixes exact-name ranking and symbol-only search values.

## [0.4.3](changelog/0.4.x/0.4.3.md) — 2026-12-10

Match published credit names, hyphenated initials, and www.doi.org URLs, and support grant-number prefix searches.

## [0.4.2](changelog/0.4.x/0.4.2.md) — 2026-12-06

Add external_id and peer_review_issn search filters, CSV current/past institution split, works DOI filtering, peer-review put_code detail, unhyphenated ORCID iDs, activity externalIds and region, opt-in usage reports, and resolver and detail-404 fixes.

## [0.4.1](changelog/0.4.x/0.4.1.md) — 2026-11-16

DOI anchors match in any letter case and URL form, resolver candidates carry their other names and dashed names match, orcid_get_profile adds email verification and record history, orcid_get_funding detail adds contributors, and a failed merge check is disclosed.

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-10-28 · ⚠️ Breaking · 🛡️ Security

Page sizes are bounded by count alone, orcid_get_works filters by work type and publication year, a deprecated ORCID iD is served as its primary record, and the server publishes an orcid-guide skill. Funding descriptions return whole.

## [0.3.4](changelog/0.3.x/0.3.4.md) — 2026-10-24

Retrieve selected funding deposits and distinguish malformed ORCID responses from empty records.

## [0.3.3](changelog/0.3.x/0.3.3.md) — 2026-10-18

Retrieve allocation items and continue bounded activity pages without losing requested work.

## [0.3.2](changelog/0.3.x/0.3.2.md) — 2026-10-03

Activity records report who asserted them, more name and identifier forms resolve, and responses stay within byte and time budgets.

## [0.3.1](changelog/0.3.x/0.3.1.md) — 2026-09-23

Response byte budget on the works tools, ORCID markup stripped from text, and preserved rate-limit errors.

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-09-23 · ⚠️ Breaking

orcid_search_researchers and orcid_resolve_researcher reject blank input instead of matching everything, add a grant_number filter and DOI/PMID URL-form normalization, phrase-quote identifier clauses, and fold accents for multilingual name/institution matching. Record-fetch tools now declare openWorldHint.

## [0.2.17](changelog/0.2.x/0.2.17.md) — 2026-09-21

Adopts @cyanheads/mcp-ts-core 0.13.6 — a rejected tool argument carries an invalid_arguments reason and a recovery hint naming the accepted keys, a case-variant key or a JSON-stringified array is accepted instead of rejected, and tool error text closes with its reason. No advertised schema changes.

## [0.2.16](changelog/0.2.x/0.2.16.md) — 2026-09-16

Adopts @cyanheads/mcp-ts-core 0.13.2 — tool argument rejections carry the structured error envelope and an upstream 5xx retries as ServiceUnavailable. Declares stateless session mode in source, and a malformed Solr query still fails fast instead of retrying as a transient outage.

## [0.2.15](changelog/0.2.x/0.2.15.md) — 2026-08-24

Restores the multi-arch Docker image: the TypeScript build stage runs on the native build platform instead of under emulation, which had left 0.2.14 with nothing published to GHCR.

## [0.2.14](changelog/0.2.x/0.2.14.md) — 2026-08-24

Adopts @cyanheads/mcp-ts-core 0.12.3 — strict tool arguments, an error-envelope-aware outputSchema, JSON Schema 2020-12, and MCP protocol revision 2026-07-28 over HTTP. MCP_SESSION_MODE settles on stateless; the test suite adds smoke, integration, and fuzz lanes.

## [0.2.13](changelog/0.2.x/0.2.13.md) — 2026-07-27 · 🛡️ Security

Non-404 upstream failures no longer leak the raw ORCID API URL to clients, and orcid_search_researchers / orcid_resolve_researcher now declare a query_failed error contract (#31); orcid_resolve_researcher's institution overlap match no longer false-positives on a single shared proper noun across differently-named institutions (#27).

## [0.2.12](changelog/0.2.x/0.2.12.md) — 2026-07-27

orcid_get_affiliations returned only { type } for every record, unwrapping the live ORCID activities payload's singular-type keys (#29); orcid_get_works gained workType (#30); orcid_get_peer_reviews gained groupIssn (#32); a dateless affiliation no longer renders a fabricated 'Dates: present' (#33).

## [0.2.11](changelog/0.2.x/0.2.11.md) — 2026-07-16

orcid_search_researchers discloses the ORCID Public API's 10,000-offset retrieval ceiling via a truncated flag and nextStart cursor (#23); the researcher-profile resource now returns researcherUrls (#24); tool and resource descriptions corrected to match actual field names and limits (#26).

## [0.2.10](changelog/0.2.x/0.2.10.md) — 2026-07-16 · 🛡️ Security

orcid_get_work_detail attaches putCode to bulk errors and normalizes whole-request failures into a redacted, still-retryable error contract (#21, #22); record-fetch tools surface their profile_not_found recovery hint (#25); the ORCID API URL no longer leaks into HTML-guard errors (#28).

## [0.2.9](changelog/0.2.x/0.2.9.md) — 2026-07-16 · 🛡️ Security

Solr reserved-character escaping closes a query-injection and upstream-500 gap in both search tools (#18); orcid_resolve_researcher gains a DOI/PMID dual-anchor fallback (#19) and filters generic institution stopwords from overlap matching (#20).

## [0.2.8](changelog/0.2.x/0.2.8.md) — 2026-07-13

orcid_resolve_researcher pairs queryUsed/totalFound with the query that actually produced them, adding primaryQuery/primaryTotalFound for audit trail (#15); docs/design.md reconciled to the 9-tool surface (#17).

## [0.2.7](changelog/0.2.x/0.2.7.md) — 2026-07-13

Local ISO 7064 checksum validation rejects invalid ORCID iDs before upstream calls (#14); orcid_get_works gains limit/offset/include_external_ids pagination, the works resource caps to a compact first-25 page (#16); adopts mcp-ts-core ^0.10.14 and Bun/Socket supply-chain hardening.

## [0.2.6](changelog/0.2.x/0.2.6.md) — 2026-06-20

Adopt @cyanheads/mcp-ts-core ^0.10.9 — devcheck gains two static guards (floating dependency specifiers, plugin marketplace manifest correctness); synced framework scripts, skills, and devcheck config. No tool, resource, or server source changed.

## [0.2.5](changelog/0.2.x/0.2.5.md) — 2026-06-19

Adopt @cyanheads/mcp-ts-core ^0.10.8 — ctx.content media collector, canvas SQL-gate invalid_sql classification, DuckdbProvider.describe() filter fix, fresh-scaffold devcheck/changelog guards; dependency refresh and synced framework scripts/skills

## [0.2.4](changelog/0.2.x/0.2.4.md) — 2026-06-19

Non-existent-iD handling for orcid_get_research_resources; start cap on orcid_search_researchers; researcher-profile resource no longer leaks the upstream URL or error body on 404

## [0.2.3](changelog/0.2.x/0.2.3.md) — 2026-06-12

Adopt @cyanheads/mcp-ts-core 0.10.6; bundle cleaner strips dev deps and dependency-shipped agent docs; explicit createApp identity; Dockerfile healthcheck

## [0.2.2](changelog/0.2.x/0.2.2.md) — 2026-06-04 · ⚠️ Breaking

orcid_get_work_detail bulk endpoint — accepts put_codes array (1–100); BREAKING: rename from put_code

## [0.2.1](changelog/0.2.x/0.2.1.md) — 2026-06-02

Adopt @cyanheads/mcp-ts-core 0.9.21 — per-request log context fix, secret-stripped error messages, withRetry fail-fast; sync skills and scripts

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-05-30

Work detail fetch, research resources tool, notFound guard for missing ORCID iDs, Solr quote fixes for name searches

## [0.1.6](changelog/0.1.x/0.1.6.md) — 2026-05-30

Enrichment adoption: query echoes, result totals, empty-result guidance in typed enrichment block; dead error contracts removed (no_results, no_candidates)

## [0.1.5](changelog/0.1.x/0.1.5.md) — 2026-05-28

mcp-ts-core ^0.9.9 → ^0.9.13: 413 body cap, HTTP session gate, quieter auth error logs, GET /mcp keywords; hosted endpoint; dep refresh

## [0.1.4](changelog/0.1.x/0.1.4.md) — 2026-05-26

Metadata alignment — author, funding, install badges, Docker badge, npm badge, FUNDING.yml

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-05-25

Fix Docker build — switch scripts from tsx to bun

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-05-25

Add mcpName field for MCP Registry publishing; trim server.json description to 100-char limit

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-05-25

ORCID iD format validation, 404 error contract fix, description cleanup

## [0.1.0](changelog/0.1.x/0.1.0.md) — 2026-05-25

Initial release — 7 tools and 2 resources for the ORCID Public API v3.0
