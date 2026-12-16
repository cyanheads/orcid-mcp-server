/**
 * @fileoverview Tests for the server's environment config: how `ORCID_CLAMP_LIMITS` parses, that
 * reading the loaded config never parses the environment, and that `setup()` loads it, so a bad
 * value stops startup and `tools/list` advertises the bound in force (#113).
 * @module tests/config/server-config.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { config } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createInMemoryStorage } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type AppOptions = {
  setup: (core: object) => void;
  tools: { name: string; input: z.ZodObject }[];
};

const createApp = vi.hoisted(() => vi.fn());
vi.mock('@cyanheads/mcp-ts-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core')>()),
  createApp,
}));

beforeEach(() => {
  vi.resetModules();
  createApp.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const loadModule = () => import('@/config/server-config.js');

describe('getServerConfig', () => {
  it('keeps its defaults when only ORCID_API_BASE_URL is set', async () => {
    vi.stubEnv('ORCID_API_BASE_URL', 'https://pub.sandbox.orcid.org/v3.0');
    vi.stubEnv('ORCID_CLAMP_LIMITS', undefined);
    const { getServerConfig } = await loadModule();

    expect(getServerConfig()).toEqual({
      orcidApiBaseUrl: 'https://pub.sandbox.orcid.org/v3.0',
      clampLimits: true,
    });
  });

  it.each([
    ['false', false],
    ['FALSE', false],
    ['0', false],
    ['off', false],
    ['true', true],
    ['1', true],
    // What a plugin host forwards for an option left blank.
    ['', true],
    [`\${user_config.ORCID_CLAMP_LIMITS}`, true],
  ])('reads ORCID_CLAMP_LIMITS=%j as %s', async (value, expected) => {
    vi.stubEnv('ORCID_CLAMP_LIMITS', value);
    const { getServerConfig } = await loadModule();

    expect(getServerConfig().clampLimits).toBe(expected);
  });

  it.each(['neither', 'falsey', '2'])('turns down ORCID_CLAMP_LIMITS=%j by name', async (value) => {
    vi.stubEnv('ORCID_CLAMP_LIMITS', value);
    const { getServerConfig } = await loadModule();

    expect(() => getServerConfig()).toThrow(
      expect.objectContaining({
        code: JsonRpcErrorCode.ConfigurationError,
        message: expect.stringContaining('ORCID_CLAMP_LIMITS'),
      }),
    );
  });
});

describe('loadedServerConfig', () => {
  it('is undefined until getServerConfig loads the config, then returns it', async () => {
    vi.stubEnv('ORCID_CLAMP_LIMITS', 'neither');
    const { getServerConfig, loadedServerConfig } = await loadModule();
    expect(loadedServerConfig()).toBeUndefined();

    vi.stubEnv('ORCID_CLAMP_LIMITS', 'false');
    expect(loadedServerConfig()).toBeUndefined();
    const loaded = getServerConfig();
    expect(loadedServerConfig()).toBe(loaded);
    expect(loaded.clampLimits).toBe(false);
  });
});

describe('the entry point', () => {
  /** The options `src/index.ts` passes to `createApp()`, under the stubbed environment. */
  async function appOptions(): Promise<AppOptions> {
    await import('@/index.js');
    return createApp.mock.calls[0]?.[0] as AppOptions;
  }

  const core = { config, storage: createInMemoryStorage() };

  const advertisedMaxDois = ({ tools }: AppOptions) => {
    const works = tools.find((tool) => tool.name === 'orcid_get_works');
    const schema = z.toJSONSchema(works!.input, { io: 'input' }) as unknown as {
      properties: { dois: { maxItems: number } };
    };
    return schema.properties.dois.maxItems;
  };

  it.each([
    ['false', 100],
    ['true', 1000],
  ])('setup() makes ORCID_CLAMP_LIMITS=%s advertise %i dois', async (value, max) => {
    vi.stubEnv('ORCID_CLAMP_LIMITS', value);
    const options = await appOptions();
    options.setup(core);

    expect(advertisedMaxDois(options)).toBe(max);
  });

  it('loads every definition under a bad ORCID_CLAMP_LIMITS and fails in setup()', async () => {
    vi.stubEnv('ORCID_CLAMP_LIMITS', 'neither');
    const options = await appOptions();

    expect(() => options.setup(core)).toThrow(
      expect.objectContaining({ code: JsonRpcErrorCode.ConfigurationError }),
    );
  });
});
