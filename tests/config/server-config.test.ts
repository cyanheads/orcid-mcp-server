/**
 * @fileoverview Tests for the server's environment config: how `ORCID_CLAMP_LIMITS` parses, how
 * `ORCID_CLIENT_ID` and `ORCID_CLIENT_SECRET` pair into client credentials, that reading the
 * loaded config never parses the environment, and that `setup()` loads it, so a bad value stops
 * startup and `tools/list` advertises the bound in force (#113).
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
  instructions?: string;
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

describe('ORCID client credentials', () => {
  const CLIENT_ID = 'APP-TESTCLIENT0001';
  const SECRET = 'secret-5f0c9e1d-test';

  it("reach no test worker from the operator's environment", () => {
    // vitest.config.ts blanks both for every project, whatever .env or the shell holds.
    expect(process.env.ORCID_CLIENT_ID).toBe('');
    expect(process.env.ORCID_CLIENT_SECRET).toBe('');
  });

  it('are absent when neither variable is set', async () => {
    const { getServerConfig } = await loadModule();

    expect(getServerConfig()).not.toHaveProperty('credentials');
  });

  it('pair the two variables, without surrounding whitespace', async () => {
    vi.stubEnv('ORCID_CLIENT_ID', ` ${CLIENT_ID} `);
    vi.stubEnv('ORCID_CLIENT_SECRET', `${SECRET}\n`);
    const { getServerConfig } = await loadModule();

    expect(getServerConfig().credentials).toEqual({ clientId: CLIENT_ID, clientSecret: SECRET });
  });

  it.each([
    ['', ''],
    ['  ', '\t'],
    [`\${user_config.ORCID_CLIENT_ID}`, `\${user_config.ORCID_CLIENT_SECRET}`],
  ])('read blank values %j and %j as unset', async (id, secret) => {
    vi.stubEnv('ORCID_CLIENT_ID', id);
    vi.stubEnv('ORCID_CLIENT_SECRET', secret);
    const { getServerConfig } = await loadModule();

    expect(getServerConfig()).not.toHaveProperty('credentials');
  });

  it.each([
    ['ORCID_CLIENT_ID', 'ORCID_CLIENT_SECRET', CLIENT_ID, ''],
    ['ORCID_CLIENT_ID', 'ORCID_CLIENT_SECRET', CLIENT_ID, '   '],
    ['ORCID_CLIENT_SECRET', 'ORCID_CLIENT_ID', SECRET, ''],
  ])(
    'turn down %s set without %s, naming both and neither value',
    async (set, unset, value, blank) => {
      vi.stubEnv(set, value);
      vi.stubEnv(unset, blank);
      const { getServerConfig } = await loadModule();

      let error:
        | { code: number; message: string; data: { issues: { envVar: string }[] } }
        | undefined;
      try {
        getServerConfig();
      } catch (e) {
        error = e as typeof error;
      }

      expect(error?.code).toBe(JsonRpcErrorCode.ConfigurationError);
      expect(error?.message).toContain('ORCID_CLIENT_ID');
      expect(error?.message).toContain('ORCID_CLIENT_SECRET');
      expect(error?.data.issues.map((issue) => issue.envVar)).toEqual([unset]);
      const exposed = `${error?.message}${JSON.stringify(error?.data)}`;
      expect(exposed).not.toContain(SECRET);
      expect(exposed).not.toContain(CLIENT_ID);
    },
  );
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

  const advertisedMaxStart = ({ tools }: AppOptions) => {
    const search = tools.find((tool) => tool.name === 'orcid_search_researchers');
    const schema = z.toJSONSchema(search!.input, { io: 'input' }) as unknown as {
      properties: { start: { maximum: number } };
    };
    return schema.properties.start.maximum;
  };

  it('setup() advertises start maximum 10,000 anonymously and 2,147,482,647 with client credentials (#147)', async () => {
    const anonOptions = await appOptions();
    anonOptions.setup(core);
    expect(advertisedMaxStart(anonOptions)).toBe(10_000);

    vi.resetModules();
    createApp.mockReset();
    vi.stubEnv('ORCID_CLIENT_ID', 'APP-TESTCLIENT0001');
    vi.stubEnv('ORCID_CLIENT_SECRET', 'secret-5f0c9e1d-test');
    const credOptions = await appOptions();
    expect(advertisedMaxStart(credOptions)).toBe(10_000);
    credOptions.setup(core);
    expect(advertisedMaxStart(credOptions)).toBe(2_147_482_647);
  });

  it('keeps static instructions mode-neutral and within the 2,048-character budget (#147)', async () => {
    const options = await appOptions();
    expect(typeof options.instructions).toBe('string');
    expect(options.instructions!.length).toBeLessThanOrEqual(2_048);
    expect(options.instructions).toContain('anonymous 10,000-offset ceiling');
  });

  it.each([
    ['false', 100],
    ['true', 1000],
  ])('setup() makes ORCID_CLAMP_LIMITS=%s advertise %i dois', async (value, max) => {
    vi.stubEnv('ORCID_CLAMP_LIMITS', value);
    const options = await appOptions();
    options.setup(core);

    expect(advertisedMaxDois(options)).toBe(max);
  });

  it('fails in setup() when only one ORCID client credential is set', async () => {
    vi.stubEnv('ORCID_CLIENT_ID', 'APP-TESTCLIENT0001');
    const options = await appOptions();

    expect(() => options.setup(core)).toThrow(
      expect.objectContaining({
        code: JsonRpcErrorCode.ConfigurationError,
        message: expect.stringContaining('ORCID_CLIENT_SECRET'),
      }),
    );
  });

  it('loads every definition under a bad ORCID_CLAMP_LIMITS and fails in setup()', async () => {
    vi.stubEnv('ORCID_CLAMP_LIMITS', 'neither');
    const options = await appOptions();

    expect(() => options.setup(core)).toThrow(
      expect.objectContaining({ code: JsonRpcErrorCode.ConfigurationError }),
    );
  });
});
