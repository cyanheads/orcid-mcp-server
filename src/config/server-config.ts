/**
 * @fileoverview Server-specific environment variable configuration for orcid-mcp-server.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

/** ORCID Public API client credentials, exchanged for a `/read-public` access token. */
export type OrcidClientCredentials = { clientId: string; clientSecret: string };

/** A credential variable: surrounding whitespace is dropped, and a blank value reads as unset. */
const credential = (description: string) =>
  z
    .string()
    .trim()
    .optional()
    .transform((value) => value || undefined)
    .describe(description);

const ServerConfigSchema = z
  .object({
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
    clientId: credential('ORCID Public API client ID; set with the client secret, or neither.'),
    clientSecret: credential('ORCID Public API client secret; set with the client ID, or neither.'),
  })
  .superRefine(({ clientId, clientSecret }, ctx) => {
    if ((clientId === undefined) === (clientSecret === undefined)) return;
    const [set, unset] =
      clientId === undefined
        ? ['ORCID_CLIENT_SECRET', 'ORCID_CLIENT_ID']
        : ['ORCID_CLIENT_ID', 'ORCID_CLIENT_SECRET'];
    ctx.addIssue({
      code: 'custom',
      path: [clientId === undefined ? 'clientId' : 'clientSecret'],
      message: `${set} is set but ${unset} is not. Set both to use ORCID client credentials, or neither for anonymous access.`,
    });
  })
  .transform(
    ({
      clientId,
      clientSecret,
      ...rest
    }): typeof rest & { credentials?: OrcidClientCredentials } =>
      clientId === undefined || clientSecret === undefined
        ? rest
        : { ...rest, credentials: { clientId, clientSecret } },
  );

/** The parsed server configuration; `credentials` is present only when both variables are set. */
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

let _config: ServerConfig | undefined;

/** Returns the parsed server configuration, lazily initialized on first call. */
export function getServerConfig(): ServerConfig {
  _config ??= parseEnvConfig(ServerConfigSchema, {
    orcidApiBaseUrl: 'ORCID_API_BASE_URL',
    clampLimits: 'ORCID_CLAMP_LIMITS',
    clientId: 'ORCID_CLIENT_ID',
    clientSecret: 'ORCID_CLIENT_SECRET',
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
