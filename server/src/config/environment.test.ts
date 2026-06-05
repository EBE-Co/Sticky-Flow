import { describe, it, expect } from 'vitest';
import {
  loadConfig,
  ConfigError,
  REQUIRED_ENV_VARS,
  OPTIONAL_SECRET_ENV_VARS,
  SECRET_ENV_VARS,
  summarizeConfig,
  type Config,
} from './environment.js';

/** A complete, valid environment used as a baseline for the tests. */
function validEnv(): Record<string, string> {
  return {
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    DB_NAME: 'stickyflow',
    DB_USER: 'kanban',
    DB_PASSWORD: 'super-secret-password',
    SESSION_SECRET: 'super-secret-session-key',
    SESSION_TTL_SECONDS: '3600',
    MCP_AUTH_TOKEN: 'super-secret-mcp-token',
    PORT: '8080',
  };
}

/** A valid environment WITHOUT MCP_AUTH_TOKEN (per-token mode). */
function validEnvNoLegacyToken(): Record<string, string> {
  return {
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    DB_NAME: 'stickyflow',
    DB_USER: 'kanban',
    DB_PASSWORD: 'super-secret-password',
    SESSION_SECRET: 'super-secret-session-key',
    SESSION_TTL_SECONDS: '3600',
    PORT: '8080',
  };
}

describe('Environment_Config loadConfig', () => {
  it('loads a fully-typed config from a valid environment', () => {
    const config: Config = loadConfig({ env: validEnv(), loadDotenv: false });

    expect(config.database).toEqual({
      host: 'localhost',
      port: 3306,
      database: 'stickyflow',
      user: 'kanban',
      password: 'super-secret-password',
    });
    expect(config.session).toEqual({
      secret: 'super-secret-session-key',
      ttlSeconds: 3600,
      cookieSecure: false,
      cookieHttpOnly: true,
      cookieSameSite: 'lax',
    });
    expect(config.mcp).toEqual({
      authToken: 'super-secret-mcp-token',
      publicUrl: 'http://localhost:5173',
    });
    expect(config.port).toBe(8080);
  });

  it('trims surrounding whitespace from values', () => {
    const env = { ...validEnv(), DB_HOST: '  db.internal  ' };
    const config = loadConfig({ env, loadDotenv: false });
    expect(config.database.host).toBe('db.internal');
  });

  it('throws ConfigError listing the NAME of a single missing variable', () => {
    const env = validEnv();
    delete (env as Record<string, string | undefined>).DB_PASSWORD;

    expect(() => loadConfig({ env, loadDotenv: false })).toThrowError(ConfigError);
    try {
      loadConfig({ env, loadDotenv: false });
      expect.unreachable('loadConfig should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const configErr = err as ConfigError;
      expect(configErr.code).toBe('CONFIG_ERROR');
      expect(configErr.missing).toEqual(['DB_PASSWORD']);
      expect(configErr.message).toContain('DB_PASSWORD');
    }
  });

  it('treats whitespace-only required variables as empty (missing)', () => {
    const env = { ...validEnv(), SESSION_SECRET: '   ' };
    try {
      loadConfig({ env, loadDotenv: false });
      expect.unreachable('loadConfig should have thrown');
    } catch (err) {
      expect((err as ConfigError).missing).toContain('SESSION_SECRET');
    }
  });

  it('lists the names of ALL missing required variables', () => {
    const env: Record<string, string | undefined> = validEnv();
    delete env.DB_HOST;
    delete env.PORT;

    try {
      loadConfig({ env, loadDotenv: false });
      expect.unreachable('loadConfig should have thrown');
    } catch (err) {
      const missing = (err as ConfigError).missing;
      expect(missing).toEqual(
        expect.arrayContaining(['DB_HOST', 'PORT']),
      );
      expect(missing).toHaveLength(2);
      for (const name of ['DB_HOST', 'PORT']) {
        expect((err as ConfigError).message).toContain(name);
      }
    }
  });

  it('rejects a non-integer port as invalid', () => {
    const env = { ...validEnv(), DB_PORT: 'not-a-number' };
    try {
      loadConfig({ env, loadDotenv: false });
      expect.unreachable('loadConfig should have thrown');
    } catch (err) {
      expect((err as ConfigError).invalid).toContain('DB_PORT');
    }
  });

  it('rejects an out-of-range port', () => {
    const env = { ...validEnv(), PORT: '70000' };
    try {
      loadConfig({ env, loadDotenv: false });
      expect.unreachable('loadConfig should have thrown');
    } catch (err) {
      expect((err as ConfigError).invalid).toContain('PORT');
    }
  });

  it('rejects a non-positive session TTL', () => {
    const env = { ...validEnv(), SESSION_TTL_SECONDS: '0' };
    try {
      loadConfig({ env, loadDotenv: false });
      expect.unreachable('loadConfig should have thrown');
    } catch (err) {
      expect((err as ConfigError).invalid).toContain('SESSION_TTL_SECONDS');
    }
  });

  it('never includes any secret VALUE in the error message', () => {
    const env: Record<string, string | undefined> = validEnv();
    // Provide present-but-invalid integers alongside secrets so both paths run.
    env.DB_PASSWORD = '   '; // becomes "missing"
    env.PORT = 'abc'; // becomes "invalid"

    try {
      loadConfig({ env, loadDotenv: false });
      expect.unreachable('loadConfig should have thrown');
    } catch (err) {
      const message = (err as ConfigError).message;
      for (const secretName of SECRET_ENV_VARS) {
        const value = validEnv()[secretName];
        // The real secret values must never appear in the error text.
        expect(message).not.toContain(value);
      }
    }
  });
});

describe('Environment_Config metadata', () => {
  it('declares the required variables covering every config domain', () => {
    const names = REQUIRED_ENV_VARS.map((spec) => spec.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'DB_HOST',
        'DB_PORT',
        'DB_NAME',
        'DB_USER',
        'DB_PASSWORD',
        'SESSION_SECRET',
        'SESSION_TTL_SECONDS',
        'PORT',
      ]),
    );
    // MCP_AUTH_TOKEN is optional (per-token mode, Req 12.5)
    expect(names).not.toContain('MCP_AUTH_TOKEN');
  });

  it('marks DB password, session secret, and MCP token as secret', () => {
    expect(SECRET_ENV_VARS).toEqual(
      expect.arrayContaining([
        'DB_PASSWORD',
        'SESSION_SECRET',
        'MCP_AUTH_TOKEN',
      ]),
    );
  });
});

describe('summarizeConfig', () => {
  it('redacts every secret field', () => {
    const config = loadConfig({ env: validEnv(), loadDotenv: false });
    const summary = summarizeConfig(config);
    const serialized = JSON.stringify(summary);

    expect(serialized).not.toContain('super-secret-password');
    expect(serialized).not.toContain('super-secret-session-key');
    expect(serialized).not.toContain('super-secret-mcp-token');
    expect(serialized).toContain('[REDACTED]');
    // Non-secret fields remain visible for diagnostics.
    expect(serialized).toContain('localhost');
    expect(serialized).toContain('8080');
  });
});

describe('production startup security validation', () => {
  function productionEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
    return {
      ...validEnv(),
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://kanban.example.com',
      MCP_PUBLIC_URL: 'https://kanban.example.com/mcp',
      CORS_ORIGINS: 'https://kanban.example.com,https://app.example.com',
      ...overrides,
    };
  }

  it('enables secure HttpOnly SameSite session cookie defaults in production', () => {
    const config = loadConfig({ env: productionEnv(), loadDotenv: false });

    expect(config.isProduction).toBe(true);
    expect(config.session.cookieSecure).toBe(true);
    expect(config.session.cookieHttpOnly).toBe(true);
    expect(config.session.cookieSameSite).toBe('lax');
    expect(config.cors.trustedOrigins).toEqual([
      'https://kanban.example.com',
      'https://app.example.com',
    ]);
  });

  it('rejects production startup without public URLs or trusted CORS origins', () => {
    try {
      loadConfig({
        env: productionEnv({
          PUBLIC_BASE_URL: undefined,
          MCP_PUBLIC_URL: undefined,
          CORS_ORIGINS: undefined,
        }),
        loadDotenv: false,
      });
      expect.unreachable('loadConfig should have thrown');
    } catch (err) {
      expect((err as ConfigError).missing).toEqual(
        expect.arrayContaining(['PUBLIC_BASE_URL', 'MCP_PUBLIC_URL', 'CORS_ORIGINS']),
      );
    }
  });

  it('rejects production startup with non-HTTPS browser or MCP URLs', () => {
    try {
      loadConfig({
        env: productionEnv({
          PUBLIC_BASE_URL: 'http://kanban.example.com',
          MCP_PUBLIC_URL: 'http://kanban.example.com/mcp',
        }),
        loadDotenv: false,
      });
      expect.unreachable('loadConfig should have thrown');
    } catch (err) {
      expect((err as ConfigError).invalid).toEqual(
        expect.arrayContaining(['PUBLIC_BASE_URL', 'MCP_PUBLIC_URL']),
      );
    }
  });

  it('rejects wildcard, null, and non-HTTPS CORS origins in production', () => {
    for (const CORS_ORIGINS of ['*', 'null', 'http://kanban.example.com']) {
      try {
        loadConfig({ env: productionEnv({ CORS_ORIGINS }), loadDotenv: false });
        expect.unreachable('loadConfig should have thrown');
      } catch (err) {
        expect((err as ConfigError).invalid).toContain('CORS_ORIGINS');
      }
    }
  });

  it('rejects enabled login or MCP auth rate limits with non-positive cooldowns', () => {
    try {
      loadConfig({
        env: productionEnv({
          LOGIN_RATE_LIMIT_ENABLED: 'true',
          LOGIN_RATE_LIMIT_COOLDOWN_SECONDS: '0',
          MCP_AUTH_RATE_LIMIT_ENABLED: 'true',
          MCP_AUTH_RATE_LIMIT_COOLDOWN_SECONDS: '0',
        }),
        loadDotenv: false,
      });
      expect.unreachable('loadConfig should have thrown');
    } catch (err) {
      expect((err as ConfigError).invalid).toEqual(
        expect.arrayContaining([
          'LOGIN_RATE_LIMIT_COOLDOWN_SECONDS',
          'MCP_AUTH_RATE_LIMIT_COOLDOWN_SECONDS',
        ]),
      );
    }
  });
});

describe('Per-token mode and legacy global token migration (Req 12.1, 12.3, 12.4, 12.5)', () => {
  it('starts successfully without MCP_AUTH_TOKEN in per-token mode (Req 12.5)', () => {
    const config = loadConfig({ env: validEnvNoLegacyToken(), loadDotenv: false });

    expect(config.mcp.authToken).toBeNull();
    expect(config.productionSecurity.legacyGlobalTokenMode).toBe('disabled');
  });

  it('defaults legacyGlobalTokenMode to enabled-with-warning when MCP_AUTH_TOKEN is present', () => {
    const config = loadConfig({ env: validEnv(), loadDotenv: false });

    expect(config.mcp.authToken).toBe('super-secret-mcp-token');
    expect(config.productionSecurity.legacyGlobalTokenMode).toBe('enabled-with-warning');
  });

  it('respects explicit LEGACY_GLOBAL_TOKEN_MODE when MCP_AUTH_TOKEN is present', () => {
    const envDisabled = { ...validEnv(), LEGACY_GLOBAL_TOKEN_MODE: 'disabled' };
    const configDisabled = loadConfig({ env: envDisabled, loadDotenv: false });
    expect(configDisabled.productionSecurity.legacyGlobalTokenMode).toBe('disabled');

    const envConversion = { ...validEnv(), LEGACY_GLOBAL_TOKEN_MODE: 'conversion-only' };
    const configConversion = loadConfig({ env: envConversion, loadDotenv: false });
    expect(configConversion.productionSecurity.legacyGlobalTokenMode).toBe('conversion-only');

    const envWarning = { ...validEnv(), LEGACY_GLOBAL_TOKEN_MODE: 'enabled-with-warning' };
    const configWarning = loadConfig({ env: envWarning, loadDotenv: false });
    expect(configWarning.productionSecurity.legacyGlobalTokenMode).toBe('enabled-with-warning');
  });

  it('ignores invalid LEGACY_GLOBAL_TOKEN_MODE values and applies defaults', () => {
    const envWithToken = { ...validEnv(), LEGACY_GLOBAL_TOKEN_MODE: 'invalid-mode' };
    const config1 = loadConfig({ env: envWithToken, loadDotenv: false });
    expect(config1.productionSecurity.legacyGlobalTokenMode).toBe('enabled-with-warning');

    const envNoToken = { ...validEnvNoLegacyToken(), LEGACY_GLOBAL_TOKEN_MODE: 'invalid-mode' };
    const config2 = loadConfig({ env: envNoToken, loadDotenv: false });
    expect(config2.productionSecurity.legacyGlobalTokenMode).toBe('disabled');
  });

  it('summarizeConfig shows null for authToken when MCP_AUTH_TOKEN is absent', () => {
    const config = loadConfig({ env: validEnvNoLegacyToken(), loadDotenv: false });
    const summary = summarizeConfig(config);
    expect((summary as any).mcp.authToken).toBeNull();
  });

  it('summarizeConfig redacts authToken when MCP_AUTH_TOKEN is present', () => {
    const config = loadConfig({ env: validEnv(), loadDotenv: false });
    const summary = summarizeConfig(config);
    expect((summary as any).mcp.authToken).toBe('[REDACTED]');
    expect(JSON.stringify(summary)).not.toContain('super-secret-mcp-token');
  });

  it('production startup works without MCP_AUTH_TOKEN (per-token mode)', () => {
    const env: Record<string, string | undefined> = {
      ...validEnvNoLegacyToken(),
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://kanban.example.com',
      MCP_PUBLIC_URL: 'https://kanban.example.com/mcp',
      CORS_ORIGINS: 'https://kanban.example.com',
    };
    const config = loadConfig({ env, loadDotenv: false });
    expect(config.isProduction).toBe(true);
    expect(config.mcp.authToken).toBeNull();
    expect(config.productionSecurity.legacyGlobalTokenMode).toBe('disabled');
  });
});
