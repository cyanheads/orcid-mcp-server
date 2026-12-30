<div align="center">
  <h1>@cyanheads/orcid-mcp-server</h1>
  <p><b>Search and retrieve researcher profiles, works, affiliations, funding, and peer review records from the ORCID registry via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools • 2 Resources</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.4.10-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/orcid-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/orcid-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/orcid-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0%2B-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/orcid-mcp-server/releases/latest/download/orcid-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22orcid-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Forcid-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://orcid.caseyjhand.com/mcp](https://orcid.caseyjhand.com/mcp)

</div>

---

## Overview

Researcher identity data from the ORCID registry. Search and disambiguate authors, build a researcher dossier from profile, works, affiliations, funding, and peer review records, and chain external identifiers to Crossref, PubMed, or arXiv.

### Tools

| Tool | Description |
|:-----|:------------|
| `orcid_search_researchers` | Search the ORCID registry using structured field params (name, affiliation with current/past/any status, keyword, ROR ID, DOI, PMID, grant number, external ID, journal peer-review ISSN), with public emails when available and separate current and past institution names on non-empty pages |
| `orcid_get_profile` | Fetch a researcher's public profile — name, other names, biography, keywords, researcher URLs, external identifiers with who added each (`sources`), public emails with verified flags, countries, and on request the record's history |
| `orcid_get_works` | Retrieve works (publications, datasets, software, preprints) for a researcher, ordered newest first, with `lastModifiedDate` and `typeCounts`, filtered by DOI, work type, publication year, and `modified_since`, paginated |
| `orcid_get_work_detail` | Accept up to 1,000 put-codes, fetch the first 100 distinct works, and return deferred codes for continuation |
| `orcid_get_affiliations` | Page employment, education, memberships and other affiliations. Count entries by section and inspect addresses (including region), deposited external identifiers and last change dates |
| `orcid_get_funding` | List grouped funding summaries (including deposited external identifiers and each group's deposits), optionally narrowed by grant number and paged by `limit` and `offset`, or select one award's deposited description, amount, funding subtype, contributors, and source |
| `orcid_get_peer_reviews` | Page peer review summaries (`putCode`, `groupId`, `groupIssn`, `externalIds`, convening organization, reviewer role, review type), filter by ISSN and completion year, count matches by year and review group, or select one deposit via `put_code` for evaluated subject metadata on open reviews |
| `orcid_get_research_resources` | List research resources — compute allocations, equipment access, lab facilities |
| `orcid_resolve_researcher` | Disambiguate an ambiguous author name to a ranked list of verified ORCID iD candidates, with other names and available public emails. A notice flags a partial ranking, a single-anchor name match, or an anchor-only answer |

### Resources

| Resource | Description |
|:---|:---|
| `orcid://researcher/{orcid_id}/profile` | Researcher profile (person section) — name, other names, bio, keywords, external IDs |
| `orcid://researcher/{orcid_id}/works` | Works list for a researcher — the 25 newest plus the total count |

All resource data is also reachable via tools. Use resources when injecting stable researcher context into a prompt; use tools when filtering or processing results is needed.

The server also publishes an agent skill, `orcid-guide` (`skill://orcid-guide/SKILL.md`, source in `skills/orcid-guide/`): identity-confirmation gates, identifier chains between the tools, and raw Solr field syntax.

## Capability reference

### `orcid_search_researchers` <sub>tool</sub>

- Structured params — `given_name`, `family_name`, `affiliation` (with `affiliation_status`: `any`, `current`, or `past`), `keyword`, `ror_id`, `doi`, `pmid`, `grant_number`, `external_id`, `peer_review_issn` — AND together automatically (`given_name` also accepts `given_names`, `given-names`, `givenNames`, `first_name`, `firstName`, and `family_name` accepts `family_names`, `family-names`, `familyNames`, `last_name`, `lastName`); `query` adds raw Solr syntax — sent as written when it is the only field, otherwise ANDed as one parenthesized group so a top-level `OR` keeps its alternatives (an exclusion-only query such as `-work-titles:*` or `-keyword:x` is ANDed ungrouped, since ORCID matches nothing for a group of only exclusions), including presence/absence queries (`-work-titles:*`, `doi-self:*`), public email lookup (`email:*@example.org`, case-sensitive, public addresses only), `profile-submission-date` / `profile-last-modified-date` ranges, and `orcid:(…)` batch lookups of up to ~300 bare iDs
- At least one param must be non-blank — an empty or whitespace-only search is rejected rather than run against the whole registry
- The free-text fields (`given_name`, `family_name`, `affiliation`, `keyword`, `grant_number`, `external_id`) refuse a value with no letter, digit, or emoji (`...`, `-`, `→`) as `unsearchable_value`, before any request: ORCID drops a clause with nothing searchable and answers the rest of the query, so the result would silently widen. Blank stays unset; with several refused values the error names the first in input order. Raw `query` is sent as written
- `given_name`, `family_name`, `affiliation`, and `keyword` each match a phrase in their own field, in every spelling a record may hold it in: an unaccented value finds every accented spelling (`Muller` finds `Müller`, `Universite de Montreal` finds `Université de Montréal`), including accents a record stores as separate combining marks, Greek accents, and the Cyrillic `ё` written `е`; an accented value finds itself and its unaccented spelling; and a straight or curly apostrophe finds either (`D'Souza` finds `D’Souza`). `given_name` and `family_name` also match records stored with `&apos;` (`O'Neill` finds `O&apos;Neill`) and join internal Unicode dashes in non-initial words (`Xiao-Ming` finds `Xiaoming`, `Al-Mansoor` finds `Almansoor`), ranking the typed spelling ahead of joined-only matches (hyphenated initials such as `J.-L.` stay unjoined). `affiliation` and `keyword` also match records stored with HTML character references (`&amp;`, `&#39;`, `&quot;`, `&#x00F3;`, e.g. `R&D` finds `R&amp;D`). `affiliation_status` (`any` default, `current`, or `past`) narrows `affiliation` to ORCID's current (`current-institution-affiliation-name`) or past (`past-institution-affiliation-name`) affiliation index using ORCID's index-time classification across all seven affiliation types (matching `currentInstitutionNames`, not proof of a current post); `current` and `past` require a non-blank `affiliation`, and `ror_id` is unaffected. Values are composed to NFC before they are searched. A `given_name` made only of spaced initials (`J.`, `J. A.`, `J.-L.`) searches for each initial as a given-name prefix instead; a 2–4 uppercase Latin letter `given_name` (`NJ`) stays phrase-matched and adds a spaced-initials hint (`"N. J."`) on zero results
- `doi` and `pmid` map to `doi-self` / `pmid-self` field queries — finds researchers who linked that specific work to their ORCID record. URL and label forms (`https://doi.org/…`, `doi:…`, `https://pubmed.ncbi.nlm.nih.gov/…/`, `PMID:…`, `PubMed ID:…`, `PubMed-ID:…`, `PubMed PMID:…`) are accepted and reduced to the bare identifier. A DOI anchors as one `doi-self` regex term that matches it in any ASCII letter case, bare or behind `http(s)://`, `dx.`, `www.`, `doi.org/`, or `doi:` in any case, whichever form the record holds, with trailing periods and commas tolerated on both typed and deposited DOIs, and with its punctuation (`< > # / ; : ( ) [ ] &`) written as the record holds it: as is, percent-encoded (`%3C`, `%2F`), or as a character reference (`&lt;`, `&amp;lt;`); it stays self-only and exact (no part-of links, no version suffixes). A DOI typed with those percent escapes (`%3C %3E %23 %2F %3B %3A %28 %29 %5B %5D`, either hex case, decoded once) or character references is decoded first, so a DOI copied from a browser's address bar works, including one whose slash after the registrant is `%2F` (`10.1177%2F…`); any other `%` sequence stays literal. A PMID anchors as one `pmid-self` regex term matching the bare digits alongside stored labels (`PMID`, `PubMed`, `PubMed ID`, `PubMed-ID`, `PubMed PMID`), PubMed URLs, space-padded forms, and trailing `.`/`/` (and ignores an optional trailing period on input). Nonblank values must contain a complete DOI (`10.`, a registrant of digits and dots such as `33.01`, `/` or `%2F`, and a non-whitespace suffix containing at least one character other than `.` or `,`) or numeric PMID; malformed and prefix-only values fail before a request. Omitted or genuinely blank fields remain unset
- Every spelling lengthens the request, and ORCID refuses one past its size limit. A search whose URL would pass 7,600 characters is sent in the widest form that fits: every spelling, then the spellings the values themselves give (as typed, unaccented, with either apostrophe, plus `&apos;` and hyphen-joined spellings on personal names), then each value only as typed, without accent, apostrophe, or other spelling variants (`given_name`, `family_name`, `affiliation`, `keyword`), without the escaped spellings of the DOI's punctuation (`doi`), or as a bare number without label, URL, or space variants (`pmid`). The `notice` names the fields matched without the spellings their values leave out (advising callers to shorten the longest value so every spelling fits, or type any missing accents), or only as typed / as a bare number. A typed DOI is sent as supplied (with trailing `.`/`,` stripped), except that a `%2F` after the registrant is decoded. A search whose request URL passes ORCID's limit fails as `query_failed` with the URL's length and the limit, and one past 8,192 characters is refused before it is sent
- `effectiveQuery` shows the query without the accented and character-reference spellings also sent, unless the `notice` says they were not searched, so `numFound` can exceed what it matches alone: page with the same inputs and `start`
- `ror_id` takes a ROR ID bare (`00f54p054`) or as a `ror.org` URL (`https://ror.org/…`, `ror.org/…`, a `www.` host, a trailing slash), in either letter case, and is reduced to the `https://ror.org/<lowercase id>` form ORCID indexes; a value that is not a ROR ID, or whose check digits do not match, is rejected before any search runs. It matches records where an affiliation (past or present), a peer review, or a research resource names an organization deposited with that ROR ID, so it also returns people who only reviewed for the organization, and it misses entries recorded by GRID ID, Ringgold ID, or name alone. To find people who worked or studied at an organization, search `affiliation` with its name in place of `ror_id`
- `grant_number` matches case-insensitive phrases across whole parts split at hyphens or slashes. Use one ASCII alphanumeric part followed by `*`, such as `R01GM*`, to match a prefix within that part. For an explicit escaped phrase use raw `query`, such as `grant-numbers:"NE\*"`. Pass the same value as `grant_number` to `orcid_get_funding` to see the award behind a hit.
- `external_id` matches a profile external identifier value (such as a Scopus Author ID, ResearcherID, or Loop profile ID) case-insensitively against `external-id-reference` across all identifier types; confirm the identifier type with `orcid_get_profile`
- `peer_review_issn` filters for researchers who recorded peer reviews for a journal ISSN (`1476-4687`, `14764687`, or `issn:1476-4687`; ISO 3297 check digit validated locally; blank means unset). Print and electronic ISSNs are separate filters in ORCID; to match both in one call, pass `query` as `peer-review-group-id:"issn:0028-0836" OR peer-review-group-id:"issn:1476-4687"`
- `rows`: results per page, default 20; a larger value (up to 10,000) is clamped to 1,000, the most ORCID serves per request, and a notice names both sizes on both surfaces. `start`: 0-based offset pagination — `0–10,000` without credentials (ORCID's anonymous Public API ceiling), or `0–2,147,482,647` when `ORCID_CLIENT_ID` and `ORCID_CLIENT_SECRET` are configured (advertised in the tool schema); deep offsets past 10,000 can still time out in ORCID Solr, returning a `Timeout` with a recovery hint to partition with non-overlapping `profile-submission-date` ranges
- A page returns `rows` results, fewer only at the end of the matches; `nextStart` is `start` plus the number returned while matches remain
- Search returns names, combined `institutionNames` and any public `emails` from ORCID's search index. `orcid_get_profile` adds verification flags. A missing `emails` field says only that the index showed no public addresses.
- A nonempty page triggers one `/csv-search/` request for `currentInstitutionNames` and `pastInstitutionNames`. If the request fails or a row is missing, the affected rows omit both fields and the response includes a notice. The text shows the combined list only when the split is unavailable or misses a name. Structured results always retain `institutionNames`.
- `currentInstitutionNames` follows ORCID's own classification: the distinct organization names of entries of any of the seven affiliation types, education and distinctions included, with no end date or an end date not yet past when ORCID last indexed the record (a year or month end date passes when that year or month ends); `pastInstitutionNames` holds the rest. A name can appear in both lists. An entry nobody closed has no end date, so neither list establishes a current post: `orcid_get_affiliations` gives each entry's dates and `lastModifiedDate`
- A search with no results says so in the `notice`, adding what `ror_id` does and does not match when it is set and suggesting spaced initials (such as `"N. J."`) when `given_name` is 2–4 uppercase Latin letters
- A row ORCID's search index lists under its deactivation placeholder name (`Given Names Deactivated` / `Family Name Deactivated`) omits `givenNames` and `familyNames`, and one sentence in the `notice` names every such iD on the page; the index can lag the record, so `orcid_get_profile` shows its current state
- Use for precise field-anchored lookups; use `orcid_resolve_researcher` for ambiguous names needing ranked disambiguation

---

### `orcid_get_profile` <sub>tool</sub>

- Accepts a bare hyphenated ORCID iD (`0000-0001-2345-6789`), a 16-character unhyphenated iD (`0000000123456789`), or an orcid.org URI (`https://orcid.org/…`, `orcid.org/…`, a `www.` host, a trailing slash, with either hyphenated or 16-character unhyphenated iD); a lowercase `x` check digit is canonicalized to `X` and unhyphenated iDs are regrouped to `NNNN-NNNN-NNNN-NNNN` before ISO 7064 check-digit validation and every API call. All seven tools that take `orcid_id` (`orcid_get_profile`, `orcid_get_works`, `orcid_get_work_detail`, `orcid_get_affiliations`, `orcid_get_funding`, `orcid_get_peer_reviews`, `orcid_get_research_resources`) accept the same forms and also accept `orcid` as an input alias for `orcid_id`; the `orcid://researcher/{orcid_id}/…` resources take the bare iD (hyphenated or 16-character unhyphenated)
- A deprecated iD — one ORCID merged into another account — resolves to the primary record on every record tool and both resources, and `orcidId`/`orcidUri` report the primary iD; on the tools, `selfAsserted` is judged against it and a `notice` names both iDs. For endpoints that can hide a merge, the tools use a redirect from another section or check `/person`. If the check fails, the notice says to retry before relying on the result
- A record ORCID withholds fails every record tool and both resources as `record_locked`, `record_unclaimed` (created on the researcher's behalf, still inside ORCID's waiting period), or `record_deactivated`: a `Conflict` error that is not retryable, with this server's own message and a recovery hint. A merged iD whose primary record is withheld fails the same way. Only `error-code` is read from ORCID's 409 body; any other 409 keeps its generic `Conflict`, and ORCID's message text never reaches the client
- Returns name, other names (former names, transliterations, initialed forms), biography, keywords, researcher URLs, external identifiers (Scopus Author ID, ResearcherID, Loop, etc.) each with `sources` naming who added it and whether it is `selfAsserted`, emails, and country codes — all in one response
- Each email carries `verified` as ORCID publishes it (shown in the text as `(verified)` / `(unverified)`); ORCID exposes only verified addresses publicly, so it reads true in practice
- `include_history` (default `false`) reads the full `/record` in place of `/person`, still one request, and adds `history`: `createdDate`, `creationMethod` (`API`, `DIRECT`, `MEMBER_REFERRED`, `WEBSITE`), `claimed`, `verifiedEmail` (private addresses included), `verifiedPrimaryEmail`, and `lastModifiedDate`, each only when ORCID published it. These are the record's trust signals. The upstream response can exceed 10 MB for a heavy publisher, and the first call for such a record can time out while ORCID builds it (call again); the activities summary is never parsed and the tool output stays small
- Only publicly visible fields are returned; researchers control per-field visibility. A `notice` names every section with no public data (e.g. "no public email addresses or countries"), since an empty section can be private rather than empty
- A record whose given and family names are exactly ORCID's deactivation placeholder (`Given Names Deactivated` / `Family Name Deactivated`, which ORCID keeps when a deactivated record is reactivated without a new name) omits both name fields, with or without `include_history`, and the `notice` says the record was deactivated and its name is unavailable. `name` is not listed among the sections that may be private; other names, credit name, and every other field are still returned
- Entry point for building a researcher dossier before fetching works or affiliations

---

### `orcid_get_works` <sub>tool</sub>

- `dois` keeps works holding at least one of up to 1,000 DOIs, counted before deduplication (bare, `doi:`, or `doi.org`, `dx.doi.org`, or `www.doi.org` URL forms; deduplicated in first-occurrence order and matched case- and prefix-insensitively across every `doi` entry on each work group regardless of relationship, even when `include_external_ids: false`). Entries and the record's values are decoded the same way and have trailing periods and commas stripped before matching (character references, and the percent escapes `%3C %3E %23 %2F %3B %3A %28 %29 %5B %5D` once, a `%2F` after the registrant included), so a DOI matches however either writes its punctuation, including a DOI copied from a citation or browser's address bar. Requested DOIs absent from every work on the record are reported record-wide in `unmatchedDois` (`**Unmatched DOIs:**` trailer) regardless of `work_types`, year bounds, or `modified_since`
- `work_types` keeps works of the listed types (ORCID's 58-value vocabulary, e.g. `journal-article`, `preprint`, `data-set`; any listed type matches, an empty list filters nothing); `year_from` and `year_to` keep works published in that inclusive range, read from the first four digits of `publicationDate`; `modified_since` keeps works whose group-level `lastModifiedDate` (latest across the group and its deposits, ISO 8601 UTC — a change date, not a publication or confirmation date) is on or after an inclusive UTC date (`YYYY-MM-DD`, treated as `00:00:00.000Z`) or UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ` with optional 1–3 fractional digits). Under a year bound or `modified_since`, works missing `publicationDate` or `lastModifiedDate` drop out and a notice counts them. All four filters compose and run over the whole record before paging, at no extra upstream cost: `matchedCount` counts the matches, `workCount` the whole record, `typeCounts` (`**By Type:**` in text) summarizes all matching works by preferred-deposit `workType` before slicing (sorted by descending count then ascending `workType`, untyped last, summing to `matchedCount`), and `appliedFilters` echoes what was applied
- Returns 25 matching works by default (each with optional `lastModifiedDate`, rendered as `**Last Modified:**`), ordered newest first by `publicationDate` — numeric `(year, month ?? 0, day ?? 0)` descending, partial dates (`YYYY`, `YYYY-MM`) after fuller dates in the same period, undated works last, multi-deposit works placed by the preferred deposit shown, and ties in ORCID order — so `limit: 1` returns the newest work in that order (unfiltered or within active filters). `limit` is clamped to 1,000 (accepted up to 10,000) with a notice naming both sizes. Page with `offset` and the returned `nextOffset`; a page holds `limit` works, fewer only at the end, and `truncated` says more remain. An offset past the matches returns a notice saying so; no match returns a notice naming the filters (the DOIs as a count) and `workCount`
- Returns optional `translatedTitle: { value, language? }` from the preferred deposit when present and distinct from `title` (HTML stripped and trimmed; `language` relayed verbatim when deposited)
- Set `include_external_ids` to `false` to drop DOI/PMID/arXiv/ISBN identifier lists for a lighter payload
- One record per ORCID work group; its identifiers are the group's — the preferred version's own, then any that another source holds, such as a PMID beside a Crossref DOI
- External identifiers are pre-formatted for chaining to Crossref, PubMed, or arXiv. Every `doi` identifier comes back with its character references and the percent escapes above decoded (`10.1002/(SICI)…:2<194::AID-JCB4>3.0.CO;2-U`, not `…&lt;194…`), on every tool that returns external identifiers; a work group whose `doi` entries differ only in case, escaping, or a `doi:` or `doi.org` prefix lists that DOI once, in its first spelling. Other identifier types and URLs are as deposited
- Summaries only — pass a work's `putCode` to `orcid_get_work_detail` for abstracts and contributor lists
- A work with two or more public deposits also lists them in `deposits` (`putCode`, optional `source`), the preferred one first in ORCID's order; a source that deposited the work twice is listed twice, and `include_external_ids: false` keeps the list. Each is a separate record for `orcid_get_work_detail`, so one can hold the abstract or contributors another lacks
- Each work lists its `sources` — the researcher, or member organizations such as Crossref or a university system — with `selfAsserted` marking what the researcher asserted; an empty list does not mean no publications

---

### `orcid_get_work_detail` <sub>tool</sub>

- `put_codes`: 1–1,000 raw codes per call (from `orcid_get_works`), deduplicated in first-occurrence order before fetching the first 100 distinct codes in one request; every record ORCID returns for them comes back, and a notice names the input cap when applied
- Returns title (and optional `translatedTitle: { value, language? }` on that deposit when present and distinct from `title`), abstract, contributors with CRediT roles, the record's external IDs, citation metadata (BibTeX or other deposited formats), journal title, and URL
- A record listing more than 100 contributors keeps the first 100 plus the researcher's own entries, matched by ORCID iD, with `contributorCount` and `contributorsTruncated` marking the cut; a citation over 8,192 bytes is left out and flagged `citationOmitted`, so a large-collaboration paper costs about what its other fields do. Even so, 100 large-collaboration records run past 1 MB: size batches to what the step needs
- Each put-code is one deposit of the work, as its source entered it, so its identifiers can be fewer than `orcid_get_works` lists for the work group, and `abstract` or `contributors` can be empty where another deposit holds them (`deposits` on `orcid_get_works` lists every put-code); `sources` names that source
- Per-put-code failures (not found or inaccessible) arrive as `errors` entries — the rest of the batch still resolves
- `deferredPutCodes` lists, in request order, the distinct codes beyond the input cap and any ORCID's answer left out; pass it as `put_codes` in another call. Notices distinguish the two causes
- An upstream rate limit surfaces as a `RateLimited` error carrying ORCID's `retryAfter` when it sent one

---

### `orcid_get_affiliations` <sub>tool</sub>

- `types` filters which sections to return: `employment`, `education`, `invited-positions`, `distinctions`, `memberships`, `qualifications`, `services`, or `all` — default is employment + education; an explicit empty list is rejected
- `limit` defaults to 25. Requests for 1,001–10,000 return at most 1,000 entries with a notice. Use `nextOffset` as `offset` with the same `types` while `truncated` is true.
- `affiliationCount` counts this page. `totalCount` and `typeCounts` cover the selected sections before paging, including sections with zero entries. Entries follow selector order, ignoring duplicates. `all` uses the section order above.
- The server reads the requested sections in parallel under one 25-second deadline and cancels sibling reads on failure. Employment and education follow merges. When either redirects, the server rereads any selected nonredirecting sections under the primary iD. If the request includes neither employment nor education and all selected sections are empty, it checks `/person` before paging to distinguish an empty record from a merged, missing or withheld one.
- Returns organization name, address (city, region, country), disambiguated ID (ROR/GRID/Ringgold), department, role, date range, `lastModifiedDate` (when the entry last changed on ORCID, ISO 8601 UTC; a change date, not a confirmation of the post; omitted when ORCID sends none), and deposited `externalIds` (`[]` when absent, e.g. journal ISSNs on `services` joining editorial affiliations to `orcid_get_peer_reviews`) across all 7 sections
- A missing `endDate` means none was deposited, not that the post is current. The text output renders a start-only entry as `Start: <date>`, an end-only entry as `End: <date>`, and never prints `present`; `lastModifiedDate` shows how long an entry has gone unchanged
- Each record's `sources` names who added it — the researcher, or a member organization such as a university research information system; an empty result does not mean no affiliation

---

### `orcid_get_funding` <sub>tool</sub>

- Without `put_code`, reads the grouped funding list in one request and returns a page of it with `view: summary`; each preferred summary exposes its optional `putCode`
- Pages by `offset` (default 0) and `limit` (default 25; a larger value, up to 10,000, is clamped to 1,000 with a notice naming both sizes). `grant_number` filters the whole record first, then the matches are paged in the order ORCID lists the groups; `nextOffset` continues and `truncated` says more remain. An offset past the matches returns an empty page and a notice naming `matchedCount`. `put_code` ignores both
- `grant_number` lists only the groups whose `grantNumbers` match, the way `orcid_search_researchers` matches it: case-insensitive whole parts in order, and ASCII letters and digits plus one star (`R01GM*`) match the start of any part. Pass the value that found the researcher to see the award behind the hit. Blank is unset, a value with no letter, digit, or emoji fails as `unsearchable_value` before any request, and `put_code` overrides it
- `totalCount` is the number of groups on the record before the filter (1 in detail), `matchedCount` the number after it (equal to `totalCount` with no filter; 1 in detail), and `fundingCount` what is returned on this page; the text prints them as `**Total Funding Records:**`, `**Matched Funding Records:**`, and `**Returned:**`, followed by `**Truncated:**` and `**Next Offset:**` when more follow. No match returns an empty list and a notice: an award can be deposited without its number, so no match does not rule it out
- Returns funding title (and optional `translatedTitle: { value, language? }` from the preferred deposit when present and distinct from `title`), type (grant, contract, award, salary-award), funder name, address (including `region`), and disambiguated ID (Crossref Funder ID/ROR), `grantNumbers`, deposited `externalIds` (`type`, `value`, optional `url`, optional `relationship`, `[]` when absent — e.g. Crossref grant DOIs and `part-of` relationships), and funding period
- One record per ORCID funding group, from its preferred version — a grant deposited twice counts once in `fundingCount`; when the group's versions record distinct award periods, such as renewals under one grant number, `periods` lists each. A group with two or more deposits lists them in `deposits` (`putCode`, optional `startDate`, `endDate`, `source`), the preferred one first: highest `display-index`, ties to the lowest put-code
- Supply a summary `putCode`, or any `putCode` in its `deposits`, as `put_code` for `view: detail`: fetches only that deposit, with its own title, optional `translatedTitle`, source, `externalIds`, and optional description, URL, `amount: { value?, currency? }`, `organizationDefinedType` (the deposit's funding subtype, free text, present only when deposited), and `contributors` (`name?`, `orcidId?`, `role?`: lead, co-lead, supported-by, or other-contribution). Decimal text is preserved exactly; missing amounts and currencies stay absent
- `contributors` is always present in detail (`[]` when none was deposited, which is not evidence the researcher had no role), in upstream order and whole, and never in summary
- The deposited description arrives whole (ORCID caps it at 5,000 characters); the text surface represents it as a JSON string so original CRLF line endings survive
- Detail-mode 404s probe `/person` so an unknown iD fails as `profile_not_found`, a known iD keeps `funding_not_found`, and a failed probe keeps `funding_not_found` with a disclosure that iD existence could not be confirmed; denied public access returns `funding_inaccessible`, and each error explains how to recover
- Funding comes from the researcher or from member organizations (funders, institutions, search-and-link tools), and each record's `sources` names which; most researchers with real grants have no entries here, and absence does not imply no funding

---

### `orcid_get_peer_reviews` <sub>tool</sub>

- Without `put_code` (`view: summary`), optionally narrows the whole record by journal `issns` (up to 100 entries before deduplication; accepts `1476-4687`, `14764687`, or `issn:1476-4687` with ISO 3297 check-digit validation; pass print and electronic ISSNs together in one call; non-ISSN groups such as `orcid-generated:*`, `fundref:*`, `publons:*`, and `ringgold:*` drop out; an empty list filters nothing). Optional `year_from` and `year_to` bound the completion year inclusively. With either bound, the notice counts otherwise matching reviews excluded for lack of a usable year. Page the matches in upstream order with `offset` (default 0) and `limit` (default 25; a larger value, up to 10,000, is clamped to 1,000 with a notice naming both sizes on both surfaces)
- `totalCount` covers the full history, `matchedCount` (`**Matched Reviews:**`) covers every match before paging, and `reviewCount` counts the current page. Continue with `nextOffset` and the same filters when `truncated` is true. Empty and past-end pages retain the totals and explain why no rows were returned.
- `yearCounts` covers all matches, newest year first and undated reviews last. `groupCount` counts distinct known `groupId` values. For a breakdown without paging through the history, use `limit: 1` and `include_group_counts: true`. `groupCounts` gives each group’s count and latest known matching year, largest groups first. A final bucket collects reviews without an ID. A group can represent a journal ISSN or another identifier, and print and electronic ISSNs count separately.
- Returns `putCode`, reviewer role (`reviewer`, `editor`, `member`, `chair`, or `organizer`), review type (`review` or `evaluation`), completion date, raw `groupId` (covering ISSN and non-ISSN groups such as `orcid-generated:*`, `fundref:*`, `publons:*`, `ringgold:*`), `groupIssn` for ISSN groups, deposited `externalIds` (`[]` when absent), and the convening organization (including `region`) ORCID records per record
- Supply a summary `putCode` as `put_code` for `view: detail` (summary filters and paging ignored, breakdowns omitted, `reviewCount: 1`, `totalCount: 1`, `matchedCount: 1`, `offset: 0`, `truncated: false`): fetches `/peer-review/{put_code}` (deprecated iDs 301-redirect) and adds optional evaluated-subject metadata (`subjectName`, `subjectType`, `subjectContainerName`, `subjectExternalId`, `subjectUrl`) for open reviews, omitted on blind reviews. Detail 404s probe `/person` to separate `profile_not_found` from `peer_review_not_found` (disclosing when the existence check could not run)
- The convening organization is often the service that imported the review (Publons, Clarivate) rather than the journal; ORCID returns no journal name, so `groupIssn` is the journal key and heads each review that has one
- Reviews come from the researcher or from member organizations that import them, and each record's `sources` names which; coverage varies widely by researcher

---

### `orcid_get_research_resources` <sub>tool</sub>

- Covers compute allocations, equipment access, lab facilities, data resources, and clinical study registrations
- A newer, sparsely populated ORCID section — most researchers have zero entries, and absence does not imply none exist
- Entries are typically deposited by resource-allocation systems (e.g. ACCESS, XSEDE) rather than added by the researcher
- Returns resource title, hosting organization (with address including `region` and disambiguated ID), external identifiers (often a portal URI), access period, and the `sources` that deposited it
- Default `view: summary` lists proposals; `proposalHosts` includes every proposal host, while `hostOrganization` keeps the first host for compatibility
- Supply a proposal's `putCode` as `put_code` for `view: detail`: each item carries its name, type, all operators in `hosts` (including `region`), external identifiers, and URL; proposal provenance stays on the resource record. Detail 404s probe `/person` so an unknown iD fails `profile_not_found`, a deprecated iD re-fetches under its primary iD, a known iD keeps `resource_not_found`, and a failed probe keeps `resource_not_found` with a merge-check disclosure
- Detail pages return `item_limit` items from `item_offset`: `item_offset` defaults to 0, `item_limit` to 25, and a larger `item_limit` returns at most 100 (accepted maximum 10,000); both require `put_code`. `itemCount`, `returnedItemCount`, `itemOffset`, `itemsTruncated`, and `nextItemOffset` describe the page; top-level `truncated` mirrors `itemsTruncated`, and `itemLimitNotice` discloses a reduced limit on both surfaces
- Each page repeats the proposal metadata. Resume at `nextItemOffset` with the same `put_code`. Empty and past-end pages have no continuation. If a nonempty allocation is exhausted, the notice gives the requested offset and item count so you can choose a lower offset.

---

### `orcid_resolve_researcher` <sub>tool</sub>

- Returns ranked candidates (`rows` default 5; a larger value, up to 10,000, returns at most 20 at every search stage) with transparent disambiguation signals: name match type (`exact`/`partial`/`other-name`/`none`), institution overlap flag, and anchor type (`doi`/`pmid`/`none`). Candidates include `otherNames` and any public `emails` in the search index. Emails do not affect ranking
- The `notice` explains caps, incomplete searches, credit-name screening and any interpretation of capital letters as initials. When only one work anchor matched the name, or an anchor alone produced the answer, it identifies the anchor and names any other one supplied. On an anchor-only result it counts candidates matching the name by `nameMatchType`. A missed name search can still turn up matching names on the linked work. With no candidates the notice gives recovery guidance for the supplied anchors.
- `primaryTotalFound` counts the initial search. `totalFound` counts the answering query before any credit-name screening. For a partial ranking the notice gives a larger `rows` value (up to 20) or a continuation through `orcid_search_researchers`. Pass the indicated `start` offset, which accounts for duplicates and screened rows. Use `fullQuery` when indicated, otherwise `queryUsed`. Search returns ORCID relevance order without match signals. The readable `queryUsed`, `relaxedQuery` and `primaryQuery` omit the added spelling patterns. `fullQuery` includes them when needed for continuation. The notice is plain text in `structuredContent` and escaped only in `content[]`.
- Name and institution comparisons are case- and accent-insensitive — `José Baselga` and `Jose Baselga` classify the same candidate identically — and fold Latin letters the way ORCID's own name index does, so `Søren Brunak` matches `Soren Brunak`, `Łukasz` matches `Lukasz`, and `Mammadov` matches `Məmmədov`; `ü` folds to `u`, never `ue`, so `Mueller` and `Müller` stay different. They also compare a dash both ways, dropped and as a space: `Min-Jun` matches `Minjun`, `Jean-Pierre` matches `Jean Pierre`, and a dashed record word also offers its parts, so `Wei` matches in `Qian-Wei`. For pure-CJK names of 2+ characters (ignoring spaces), `family+given`, `given+family`, and `creditName` equal to the input ignoring spaces grade `exact` (and matching `otherNames` grade `other-name`), without promoting longer given names
- The `affiliation` constraint, full-name and credit-name phrases, and the `other-names` stage match every spelling a record may hold the value in: an unaccented value finds every accented spelling, an accented one finds itself and its unaccented spelling, either apostrophe is found, personal names also match `&apos;` (`O'Donnell` finds `O&apos;Donnell`) and hyphen-joined non-initial spellings (`Xiao-Ming Wang` finds `Xiaoming Wang`, with typed ranked first), and `affiliation` also matches character references. A stage whose query would pass ORCID's request size limit is sent in the widest form that fits (every spelling, the spellings the values give, then those values and the DOI's punctuation only as typed, and the PMID only as a bare number; before any of those, a typed suffix, credential, or title gives up its other spellings, then its ranking), and the `notice` names what every search the call sent matched without the spellings its values leave out (advising callers to shorten the longest value so every spelling fits, or type any missing accents), or only as typed / as a bare number: the query that produced the candidates first, then each value only earlier searches that actually found nothing sent that way, named once. The relaxed name for a name without a byline initial, the split-initials byline, and the first and last words are skipped when even their typed query would pass the limit, and left out of a single-anchor name union that would; the exact phrase, byline, other names, and anchor-only stages always run, and the `notice` names what was skipped or left out. A candidate ORCID's search index lists under its deactivation placeholder name omits `givenNames` and `familyNames`, is graded without the placeholder, and has its iD named in one sentence of the `notice`
- When `doi` or `pmid` is provided (bare, labeled, or as a URL; trailing `.`/`,` tolerated on DOIs, optional trailing `.` on PMIDs), uses `doi-self` or `pmid-self` regex anchoring — researchers who have linked that work to their ORCID record are near-deterministic matches
- `name` and `affiliation` refuse a value with no letter, digit, or emoji as `unsearchable_value`, before any request, for the reason given under `orcid_search_researchers`; a blank `affiliation` stays unset. Words ORCID cannot search are ignored when grading, so `Doudna - J.` grades as `Doudna J.` does
- Accepts a full name (`Jennifer Doudna`), a byline with spaced or run-together citation initials (`J. Doudna`, `J.-L. Picard`, `Dr. S. K. Tripathy`, `K. Kim`, `Doudna JA`, `Doudna, JA`), `Family, Given` (`Doudna, Jennifer`, read as `Jennifer Doudna`), or a pure-CJK name written family name first (`김민준`, `王晓明`, `長谷川太郎`, `王 晓明`, `김 민준`). For a romanized family-first name, use a comma (`Zhang, Wei`) to specify the order. A leading Latin initial or an initial paired with a single surname can match a first-name prefix (ignoring leading recognized titles on candidate fields, and never letting one token satisfy both the initial and surname). Middle and secondary initials do not count toward a partial match. A suffix, credential, or title (`Jr.`, `III`, `PhD`, `Dr.`) may stay in the name: a title before it, a suffix or credential after it or after a comma
- Searches given/family and published credit names together as an exact phrase first (for pure-CJK names, ORing family-first `(family-name AND given-names)` splits across every code-point split of an unspaced 2+ character name or the single `(family, given)` pair of a two-part spaced name, dropped cleanly if URL length requires). For a name of two or more words, a given and family match ranks ahead of one that matches only a credit name (and typed hyphenation ahead of joined-only). Two Latin-script words without initials, affixes or a comma can match people who write the names in either order. When fewer than `rows` candidates grade `exact`, the resolver also tries the relaxed phrase at the same scope. It keeps exact matches first and fills the remaining slots from the relaxed results. A one-surname byline (`K. Miller`, `J. Smith`, `J. A. Smith`, `J.-L. Picard`, `K. Kim`) uses the same stop rule but keeps all name-matching phrase hits. In both cases an iD appears only once. A full exact page needs no second query.
- The resolver tries exact and relaxed names at the requested affiliation before trying them without it. Next come other names, then a split reading of run-together initials (`Doudna JA`, `Doudna, JA`, `De Vries JA`), with the affiliation first. A stronger literal match counts when the capitalized word itself matches. For names of three or more words the last fallback uses only the first and last words without the affiliation. It comes last because it drops words the caller supplied. Stages without a clause are skipped. A split page with no name matches lets the search continue. The notice identifies the letters when the split reading supplies the answer.
- The exact phrase keeps the name as typed, except that a suffix or credential after a comma moves after the name words and a title before them, where records hold them (`John F. Smith, Jr` searches `"John F. Smith Jr"`); a comma-reordered 2-part name with a generational suffix (`Sanchez, Alfredo Jr.` or `Sanchez, Alfredo, Jr.`) searches both placements (`"Alfredo Sanchez Jr."` and `"Alfredo Jr. Sanchez"`) and grades both `exact`; one credential in capitals alone after the comma keeps the `Family, Given` reading (`Al Mamun, MD` searches `"MD Al Mamun"`, since `Md` is a given name), and a title typed before the family name is also searched where it was typed (`Dr. med. Schwarz, Silke` searches `"Dr med Silke Schwarz"` or `"Silke Dr. med. Schwarz"`). The relaxed name, other names, and first and last words search the name words alone, leaving out a suffix, credential, or title when at least two name words remain, and the relaxed and first-and-last searches rank the records that hold the most of them first, in any common spelling (`PhD`, `Ph.D.`, or `Ph. D.`; `Prof.` or `Professor`; `III` or `3rd`; titles written together, as `Prof.Dr.`; capitals-only forms that collide with names — `MD`, `MBA`, `EdD`, `II`, `IV`, plus `PD` — are searched only when typed, though typing `MD`/`MBA`/`EdD` still expands to punctuated forms such as `M.D.`), and those candidates are listed ahead of an `exact` one that holds fewer (only a `Jr.` or `III` counts in the listing when one is typed). The relaxed name is the non-initial words as a phrase that allows two extra words, or one per initial when there are more: `David Relman` finds `David A. Relman`, `Jennifer A. Doudna` finds `Jennifer Anne Doudna`, and a two-word name also matches in the other order (`Steinegger Martin` finds `Martin Steinegger`; three words in another order are not covered). One other word beside initials keeps the surname-plus-first-initial form of `J. Doudna` — or, when the initial starts a surname token (`K. Kim`, `M. Martin`, `M. Smith-Miller`), searches `family-name` and `given-names` separately so the surname cannot satisfy the initial wildcard. If that search has no usable match, the resolver can check credit names separately at the same scope. A qualifying credit name must contain the surname and a distinct matching first initial. A one-word or initials-only name has no relaxed name. A relaxed or first-and-last match grades `partial`, or `exact` when only a credential or title was left out (a record without a typed `Jr.` or `III` grades `partial` at most), and a relaxed match at the affiliation ranks ahead of an exact name elsewhere. With both work anchors, the name stages are ORed against DOI then PMID separately (with a per-anchor split-initials retry when those return 0) before trying each anchor alone. A name whose exact phrase satisfies the stop rule sends one search. With both anchors and an affiliation, a name such as `De Vries DA` can require up to 18 searches, including split initials and separate credit-name checks. The searches share a 25-second deadline.
- Exact and partial name signals include published credit names. Exact institution matches include short names such as `MIT` and `University of Ulm`. Non-identical institutions still need a contiguous run with a distinctive word
- No synthetic scores — raw signal fields only, so callers can apply their own ranking logic

---

### `orcid://researcher/{orcid_id}/profile` <sub>resource</sub>

- Returns name, other names, biography, keywords, researcher URLs, and external identifiers as `application/json`
- `{orcid_id}` is the bare iD — hyphenated (`0000-0001-2345-6789`) or 16-character unhyphenated (`0000000123456789`), with an `X` or `x` check digit — a URI segment cannot carry the `https://orcid.org/` form
- Fails with a typed `data.reason` and a recovery hint, like the tools: `invalid_orcid_id` for a checksum-invalid iD (rejected locally, before any upstream call), `profile_not_found` for an iD ORCID does not know or a record with no public name (a deactivated record whose name is ORCID's placeholder fails this way, and the message says it was deactivated), and `record_locked`, `record_unclaimed`, or `record_deactivated` when ORCID withholds the record (a read answers -32602 with the same `data.reason`)
- Prefer the `orcid_get_profile` tool when the response needs to flow into conditional logic

---

### `orcid://researcher/{orcid_id}/works` <sub>resource</sub>

- Returns the 25 newest works by `publicationDate` (partial dates after fuller dates in the same period, undated works last, ties in ORCID order; includes optional `translatedTitle` when present) plus `workCount` (the total available) as `application/json`
- `{orcid_id}` is the bare iD — hyphenated (`0000-0001-2345-6789`) or 16-character unhyphenated (`0000000123456789`), with an `X` or `x` check digit
- Fails with `invalid_orcid_id` (checksum, before any upstream call), `profile_not_found` (unknown iD, `data.orcidId` included), or `record_locked`, `record_unclaimed`, or `record_deactivated` when ORCID withholds the record, each with a recovery hint
- No cursor pagination on this resource — use the `orcid_get_works` tool to page the full list or filter results
- DOIs and PMIDs in the response are ready for Crossref or PubMed chaining

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

ORCID-specific:

- ORCID Public API v3.0 (`https://pub.orcid.org/v3.0`) — no API key required for public read endpoints; optional client credentials raise the daily quota and lift search `start` past 10,000
- `expanded-search` as the primary search backend — returns ORCID iD, name, public email and institution data inline, eliminating N+1 profile fetches, paired with `/csv-search/` on non-empty `orcid_search_researchers` pages for current vs past institution names
- Parallel per-section affiliation fetches (`/employments`, `/educations`, `/invited-positions`, `/distinctions`, `/memberships`, `/qualifications`, `/services`) under the call's shared 25-second deadline — fetches only the requested sections (2 by default, 7 for `all`) instead of pulling the full `/activities` payload, cancelling sibling requests on failure
- External identifiers (DOIs, PMIDs, arXiv IDs) surfaced in works responses in formats ready for cross-server chaining to Crossref, PubMed, or arXiv
- Inline markup that depositing systems leave in work titles, abstracts, funding and research-resource titles, work and funding translated titles, and peer-review subject titles/venues (`<i>`, `<sup>`, `<h4>`) is stripped to plain text, whether the record stores the tags raw or entity-encoded; a `<` or `>` that is not a tag (`p<0.05`) stays; the deposited citation is relayed verbatim
- HTML character references decode wherever text is returned: every HTML5 named reference (`&ndash;`, `&eacute;`), numeric references, and a reference behind an encoded ampersand at any depth (`&amp;amp;ndash;` becomes `–`) in titles, translated titles, abstracts, personal names, other names, keywords, researcher URL names, contributor names, source and assertion-origin names, organization names, cities, regions, departments, roles, institution lists on search and resolver rows, and the biography. Non-markup text (names, keywords, organizations, departments, roles, institutions, and biography) is decoded only, never tag-stripped, so `Foo <Bar> Ltd` survives, and an encoded tag there stays literal text. Unknown names and invalid numeric references stay as written. A DOI identifier also has the percent escapes of its punctuation decoded (`%3C`, `%2F`). Country, other identifiers, URLs, the citation, and the funding description stay as deposited

Agent-friendly output:

- Provenance — `orcid_resolve_researcher` returns raw disambiguation signals (name match type, institution overlap, anchor type) instead of a synthetic confidence score
- Who asserted each item — every record from the six activity tools and each `externalIdentifiers` entry on `orcid_get_profile` carries `sources`: the person or member organization that added it (a university system, funder, Crossref, Scopus, Web of Science) and whether the researcher asserted it (`selfAsserted`); grouped works and funding list every source in the group
- Truncation awareness — pages are sized by count alone and a request over a tool's cap returns the cap with a notice; `orcid_search_researchers` reports `numFound` and a `truncated` flag against the active offset ceiling (10,000 anonymous, or 2,147,482,647 with client credentials), with `nextStart` to continue; `orcid_get_works`, `orcid_get_funding`, and `orcid_get_peer_reviews` report `matchedCount` and `truncated` against the requested page (with `workCount` or `totalCount` for the whole record), each with `nextOffset` to continue. Affiliations page with `nextOffset` over `totalCount` for the selected sections. `orcid_get_research_resources` detail reports `truncated` with `nextItemOffset`
- Merged accounts and detail 404s — a deprecated ORCID iD is served from the primary record it was merged into, reported under the primary iD with a notice naming both, including on bulk work detail, research resources and allocation detail through a `/person` check. Affiliation sections that hide redirects use employment, education or `/person` to find the primary iD. Detail 404s on funding, peer reviews, and research resources also probe `/person` to separate an unknown iD (`profile_not_found`) from a missing put-code, and disclose when that check could not run so callers know to retry before trusting an empty or not-found result; a record ORCID locks, leaves unclaimed, or deactivates fails as `record_locked`, `record_unclaimed`, or `record_deactivated` on every record tool and both resources, including where that `/person` check or a merged iD's primary record finds it, since a retry cannot help
- Partial failure isolation — `orcid_get_work_detail` returns per-put-code errors alongside successfully resolved works instead of failing the whole batch, and names any put-codes past the 100-code fetch cap or missing from ORCID's answer
- Empty-result guidance — `orcid_get_works`, `orcid_get_affiliations`, `orcid_get_funding`, `orcid_get_peer_reviews`, and `orcid_get_research_resources` return a notice when a result is empty, explaining that this may mean neither the researcher nor a member organization added entries, or that visibility settings hide them, rather than confirmed absence; `orcid_get_profile` names each section with no public data
- Record text marked as data — in the text output, biographies and abstracts render as blockquotes, names, titles, and organization names are kept to one line, and a deposited citation sits in a code fence it cannot close, so text a researcher or depositing system wrote never reads as the server's own headings or labels; `structuredContent` carries every value verbatim

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http orcid-mcp-server https://orcid.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add orcid-mcp-server -- npx -y @cyanheads/orcid-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "orcid-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/orcid-mcp-server"]
    }
  }
}
```

No API key is required: the ORCID Public API is open for public read access, and optional client credentials raise the daily quota and lift search `start` past 10,000 (see [Configuration](#configuration)). It is open for non-commercial use under [ORCID Public API ToS §2](https://info.orcid.org/public-client-terms-of-service/). For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

All configuration is validated at startup via Zod schemas in `src/config/server-config.ts`. Key environment variables:

| Variable | Description | Default |
|:---------|:------------|:--------|
| `ORCID_API_BASE_URL` | Override the ORCID API base URL. Useful for pointing at the sandbox (`https://pub.sandbox.orcid.org/v3.0/`). | `https://pub.orcid.org/v3.0` |
| `ORCID_CLAMP_LIMITS` | `false` limits the `orcid_get_works` `dois` filter to 100 entries per call instead of 1,000, in the advertised schema too. Page sizes (`rows`, `limit`) are unaffected. Any value that isn't a boolean stops startup. | `true` |
| `ORCID_CLIENT_ID` | ORCID Public API client ID (`APP-…`), from Developer Tools on your ORCID record. Set it with `ORCID_CLIENT_SECRET` to read under your client's quota of 100,000 requests a day instead of the anonymous 25,000 per IP address and lift search `start` past 10,000. | none |
| `ORCID_CLIENT_SECRET` | The client secret for `ORCID_CLIENT_ID`. Set both or neither; setting only one stops startup. | none |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http` | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | HTTP endpoint path | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session mode: `auto`, `stateful`, or `stateless`. This server declares `stateless` in `createApp()` — no tool asks the caller for input mid-handler — and a set value overrides it. | `stateless` |
| `MCP_PUBLIC_URL` | Public origin for TLS-terminating reverse-proxy deployments | none |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth` | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.) | `info` |
| `MCP_GC_PRESSURE_INTERVAL_MS` | Opt-in Bun-only forced-GC pressure loop (ms). Try `60000` if heap growth is observed under sustained HTTP load. | `0` (disabled) |
| `LOGS_DIR` | Directory for log files (Node.js only) | `<project-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1` | `in-memory` |
| `OTEL_ENABLED` | Enable OpenTelemetry | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### ORCID client credentials

The server works without credentials, on ORCID's anonymous Public API: 25,000 reads a day per IP address, at 12 requests a second with bursts of 40. A busy deployment can use up that allowance. To raise it, register a free Public API client (sign in to orcid.org, open Developer Tools, and register for Public API credentials), then set `ORCID_CLIENT_ID` and `ORCID_CLIENT_SECRET`. The server exchanges them once for a `/read-public` access token and sends it with every request, which moves reads to the client's quota of 100,000 a day and allows `orcid_search_researchers` to page `start` past 10,000 (up to 2,147,482,647); the rate limit is unchanged. If ORCID refuses the credentials, each call fails with a configuration error naming both variables, and the server never falls back to anonymous requests. The token header takes about 60 characters of the request size ORCID accepts, so a raw `orcid_search_researchers` query within that margin of the limit is refused as too long.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install:**

  ```sh
  git clone https://github.com/cyanheads/orcid-mcp-server.git
  cd orcid-mcp-server && bun install
  cp .env.example .env   # no required variables
  ```

- **Build and run:**

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:stdio
  # or
  bun run start:http
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck   # Lint, format, typecheck, security
  bun run test       # Vitest test suite
  bun run lint:mcp   # Validate MCP definitions against spec
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/orcid-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/orcid-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/orcid-mcp-server:latest"]`. To build locally, `docker build -t orcid-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:----------|:--------|
| `src/index.ts` | `createApp()` entry point — registers tools and resources, inits services. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`). Nine tools across search, disambiguation, profile, works, work detail, affiliations, funding, peer reviews, and research resources. |
| `src/mcp-server/resources` | Resource definitions (`*.resource.ts`). Profile and works resources. |
| `src/services/orcid` | ORCID Public API v3.0 service layer — search, record section fetchers, retry/backoff. |
| `skills/` | Agent skill published over MCP and in the npm package, Docker image, and `.mcpb` bundle (`orcid-guide`). |
| `tests/` | Unit and integration tests mirroring `src/`. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for request-scoped logging, `ctx.state` for tenant-scoped storage
- Register new tools and resources in the `createApp()` arrays
- Wrap ORCID API calls: validate raw response → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

Apache-2.0 — see [LICENSE](./LICENSE) for details.
