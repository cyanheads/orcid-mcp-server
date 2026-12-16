/**
 * @fileoverview Server-specific environment variable configuration for orcid-mcp-server.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  orcidApiBaseUrl: z
    .string()
    .url()
    .default('https://pub.orcid.org/v3.0')
    .describe('ORCID Public API base URL (default: https://pub.orcid.org/v3.0)'),
  clampLimits: z
    .stringbool()
    .default(true)
    .describe(
      'When false, orcid_get_works takes at most 100 dois entries per call instead of 1,000 (default: true). Page sizes are unaffected.',
    ),
});

/** The parsed server configuration. */
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

let _config: ServerConfig | undefined;

/** Returns the parsed server configuration, lazily initialized on first call. */
export function getServerConfig(): ServerConfig {
  _config ??= parseEnvConfig(ServerConfigSchema, {
    orcidApiBaseUrl: 'ORCID_API_BASE_URL',
    clampLimits: 'ORCID_CLAMP_LIMITS',
  });
  return _config;
}

/**
 * The configuration {@link getServerConfig} has loaded, or undefined before it runs. Never parses
 * the environment: schema metadata is read while the tool modules are still being imported, where
 * a bad variable would exit on a raw stack instead of the startup banner.
 */
export function loadedServerConfig(): ServerConfig | undefined {
  return _config;
}
