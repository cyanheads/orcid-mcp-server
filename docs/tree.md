# orcid-mcp-server - Directory Structure

Generated on: 2026-12-30 03:31:05

```text
orcid-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   └── template.md
├── docs/
│   ├── design.md
│   └── idea.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── orcid-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   │       ├── researcher-profile.resource.ts
│   │   │       └── researcher-works.resource.ts
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── get-affiliations.tool.ts
│   │       │   ├── get-funding.tool.ts
│   │       │   ├── get-peer-reviews.tool.ts
│   │       │   ├── get-profile.tool.ts
│   │       │   ├── get-research-resources.tool.ts
│   │       │   ├── get-work-detail.tool.ts
│   │       │   ├── get-works.tool.ts
│   │       │   ├── index.ts
│   │       │   ├── resolve-researcher.tool.ts
│   │       │   └── search-researchers.tool.ts
│   │       ├── deprecated-id-notice.ts
│   │       ├── external-ids.ts
│   │       ├── format-date-range.ts
│   │       ├── name-reading.ts
│   │       ├── notices.ts
│   │       ├── record-sources.ts
│   │       ├── search-failure.ts
│   │       ├── third-party-text.ts
│   │       └── unsearchable-value.ts
│   ├── services/
│   │   └── orcid/
│   │       ├── accent-spellings.ts
│   │       ├── csv-search.ts
│   │       ├── markup-text.ts
│   │       ├── normalizers.ts
│   │       ├── orcid-id.ts
│   │       ├── orcid-service.ts
│   │       ├── orcid-token.ts
│   │       ├── search-url.ts
│   │       ├── solr-query.ts
│   │       ├── text-folding.ts
│   │       ├── types.ts
│   │       ├── upstream-schemas.ts
│   │       └── withheld-record.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fuzz/
│   │   ├── resources.fuzz.test.ts
│   │   └── tools.fuzz.test.ts
│   ├── helpers/
│   │   ├── cpu-growth.ts
│   │   ├── search-query.ts
│   │   └── served-record.ts
│   ├── integration/
│   │   ├── fixtures/
│   │   │   ├── deprecated-id.json
│   │   │   └── research-resource-detail.json
│   │   ├── activity-contracts.int.test.ts
│   │   ├── affiliations.int.test.ts
│   │   ├── deactivation-placeholder.int.test.ts
│   │   ├── deprecated-id.int.test.ts
│   │   ├── doi-escapes.int.test.ts
│   │   ├── funding-award.fixture.json
│   │   ├── funding-contributors.fixture.json
│   │   ├── funding-detail.int.test.ts
│   │   ├── markup-text.int.test.ts
│   │   ├── orcid-api-fixtures.ts
│   │   ├── orcid-id-forms.int.test.ts
│   │   ├── profile-record.fixture.json
│   │   ├── record-contracts.int.test.ts
│   │   ├── research-resource-detail.int.test.ts
│   │   ├── search-contracts.int.test.ts
│   │   └── withheld-record.int.test.ts
│   ├── resources/
│   │   ├── researcher-profile.resource.test.ts
│   │   ├── researcher-works.resource.test.ts
│   │   └── resources-extended.test.ts
│   ├── scripts/
│   │   └── bundle-agent-docs.test.ts
│   ├── services/
│   │   └── orcid/
│   │       ├── accent-spellings.test.ts
│   │       ├── affiliation-selectors.test.ts
│   │       ├── csv-search.test.ts
│   │       ├── identifier-cost.test.ts
│   │       ├── markup-text.test.ts
│   │       ├── normalizers-extended.test.ts
│   │       ├── normalizers-sources.test.ts
│   │       ├── normalizers-text.test.ts
│   │       ├── normalizers.test.ts
│   │       ├── orcid-id.test.ts
│   │       ├── orcid-service.test.ts
│   │       ├── orcid-token.test.ts
│   │       ├── search-url.test.ts
│   │       ├── solr-query.test.ts
│   │       ├── text-folding.test.ts
│   │       └── upstream-validation.test.ts
│   ├── smoke/
│   │   └── definitions.smoke.test.ts
│   └── tools/
│       ├── annotations.tool.test.ts
│       ├── deprecated-id-notice.test.ts
│       ├── get-affiliations.tool.test.ts
│       ├── get-funding.tool.test.ts
│       ├── get-peer-reviews.tool.test.ts
│       ├── get-profile.tool.test.ts
│       ├── get-research-resources.tool.test.ts
│       ├── get-work-detail.tool.test.ts
│       ├── get-works.tool.test.ts
│       ├── identifier-validation.tool.test.ts
│       ├── name-reading.test.ts
│       ├── notices.test.ts
│       ├── pagination-caps.tool.test.ts
│       ├── record-sources.test.ts
│       ├── request-size-fallback.tool.test.ts
│       ├── resolve-researcher-caps.tool.test.ts
│       ├── resolve-researcher-extended.tool.test.ts
│       ├── resolve-researcher-name-forms.tool.test.ts
│       ├── resolve-researcher-notices.tool.test.ts
│       ├── resolve-researcher.tool.test.ts
│       ├── search-researchers-extended.tool.test.ts
│       ├── search-researchers.tool.test.ts
│       ├── security.tool.test.ts
│       └── third-party-text.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
