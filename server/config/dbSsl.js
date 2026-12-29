'use strict';

/**
 * ============================================================
 * AirIsDrop — P1-A2: MySQL TLS / CA Bundle Configuration Helper
 * ============================================================
 * Centralizes TLS & CA bundle resolution for all MySQL pools
 * (master, direct master, replica, and mysql.js fallback).
 *
 * Environment variables:
 *   DB_SOCKET_PATH             — Unix socket path (skips TCP TLS when set)
 *   DB_SSL                     — 'true' | 'false' (defaults enabled in production)
 *   DB_SSL_CA_PEM              — Inline PEM or base64-encoded CA certificate
 *   DB_SSL_CA_PATH             — Path to CA certificate bundle (.pem/.crt)
 *   DB_SSL_REJECT_UNAUTHORIZED — 'true' | 'false' (defaults to true when CA is set)
 * ============================================================
 */

const fs = require('fs');

function cleanEnv(raw) {
  if (typeof raw !== 'string') return '';
  let trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function decodeCaPem(rawPem) {
  const cleaned = cleanEnv(rawPem);
  if (!cleaned) return null;
  // Support escaped newlines (\n) in single-line env vars
  const unescaped = cleaned.replace(/\\n/g, '\n');
  if (unescaped.includes('-----BEGIN CERTIFICATE-----')) {
    return unescaped;
  }
  // Support base64-encoded PEM bundles
  try {
    const decoded = Buffer.from(cleaned, 'base64').toString('utf8');
    if (decoded.includes('-----BEGIN CERTIFICATE-----')) {
      return decoded;
    }
  } catch {
    // fall through to raw value
  }
  return unescaped;
}

/**
 * Resolve MySQL SSL configuration from environment variables.
 * Never logs PEM contents or credentials.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {{ enabled: boolean, mode: string, hasCa: boolean, rejectUnauthorized: boolean, ssl: object|undefined }}
 */
function resolveDbSslConfig(env = process.env) {
  const socketPath = cleanEnv(env.DB_SOCKET_PATH);
  if (socketPath) {
    return {
      enabled: false,
      mode: 'unix-socket',
      hasCa: false,
      rejectUnauthorized: false,
      ssl: undefined,
    };
  }

  const nodeEnv = cleanEnv(env.NODE_ENV) || 'development';
  const isProd = nodeEnv === 'production';
  const dbSslRaw = cleanEnv(env.DB_SSL).toLowerCase();
  const sslEnabled = dbSslRaw === 'true' || (isProd && dbSslRaw !== 'false');

  if (!sslEnabled) {
    return {
      enabled: false,
      mode: 'disabled',
      hasCa: false,
      rejectUnauthorized: false,
      ssl: undefined,
    };
  }

  let ca = null;
  const caPemRaw = cleanEnv(env.DB_SSL_CA_PEM);
  const caPath = cleanEnv(env.DB_SSL_CA_PATH);

  if (caPemRaw) {
    ca = decodeCaPem(caPemRaw);
  } else if (caPath) {
    if (!fs.existsSync(caPath)) {
      throw new Error(`[dbSsl] DB_SSL_CA_PATH file not found: ${caPath}`);
    }
    ca = fs.readFileSync(caPath, 'utf8');
  }

  const hasCa = Boolean(ca);
  const rejectRaw = cleanEnv(env.DB_SSL_REJECT_UNAUTHORIZED).toLowerCase();

  let rejectUnauthorized;
  if (rejectRaw === 'true') {
    rejectUnauthorized = true;
  } else if (rejectRaw === 'false') {
    if (isProd && !hasCa) {
      console.warn('[dbSsl] WARNING: DB_SSL_REJECT_UNAUTHORIZED=false in production without CA bundle');
    } else if (isProd && hasCa) {
      console.warn('[dbSsl] WARNING: DB_SSL_REJECT_UNAUTHORIZED=false overrides CA verification in production');
    }
    rejectUnauthorized = false;
  } else {
    // Default safely to true when a CA bundle is provided
    if (hasCa) {
      rejectUnauthorized = true;
    } else {
      const strictSsl = cleanEnv(env.DB_SSL_STRICT).toLowerCase() === 'true';
      if (isProd && strictSsl) {
        throw new Error('[dbSsl] DB_SSL_STRICT=true in production requires DB_SSL_CA_PEM or DB_SSL_CA_PATH.');
      }
      if (isProd) {
        console.warn(
          '[dbSsl] WARNING: TLS enabled in production without DB_SSL_CA_PEM/DB_SSL_CA_PATH; ' +
          'set DB_SSL_CA_PEM (Aiven ca.pem) in Render Environment to enforce strict certificate verification.'
        );
      }
      rejectUnauthorized = false;
    }
  }

  const ssl = {
    rejectUnauthorized,
    ...(ca ? { ca } : {}),
  };

  return {
    enabled: true,
    mode: hasCa ? (rejectUnauthorized ? 'ca-verified' : 'ca-loaded-noverify') : (rejectUnauthorized ? 'system-ca-verified' : 'tls-unverified'),
    hasCa,
    rejectUnauthorized,
    ssl,
  };
}

module.exports = {
  resolveDbSslConfig,
  decodeCaPem,
};
