import { createHash, randomBytes } from "node:crypto";
import * as oidc from "openid-client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppConfig } from "./config.ts";
import type { QueryExecutor } from "./db.ts";
import type { Db } from "./db.ts";
import { recordAudit } from "./audit.ts";
import { DEMO_USER_EMAIL, DEMO_USER_ID, DEMO_USER_NAME } from "./seed.ts";
import type { AuthUser } from "../shared/types.ts";

export interface AuthInfo {
  user: AuthUser;
  sessionId: string;
}

export interface AuthedRequest extends FastifyRequest {
  auth?: AuthInfo;
}

const DEV_SUBJECT = "dev:local";

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

function sessionTtlMs(config: AppConfig): number {
  return config.sessionTtlDays * 24 * 60 * 60 * 1000;
}

function setSessionCookie(reply: FastifyReply, token: string, config: AppConfig): void {
  reply.setCookie(config.cookieName, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure,
    maxAge: Math.floor(sessionTtlMs(config) / 1000)
  });
}

function clearSessionCookie(reply: FastifyReply, config: AppConfig): void {
  reply.clearCookie(config.cookieName, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure
  });
}

export async function createSession(db: QueryExecutor, config: AppConfig, userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken();
  const expiresAt = new Date(Date.now() + sessionTtlMs(config));
  await db.query(
    "INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3::timestamptz)",
    [hashToken(token), userId, expiresAt.toISOString()]
  );
  return { token, expiresAt };
}

export async function authenticateRequest(
  db: QueryExecutor,
  config: AppConfig,
  request: FastifyRequest
): Promise<AuthInfo | null> {
  const token = request.cookies?.[config.cookieName];
  if (!token) return null;
  const id = hashToken(token);
  const rows = await db.query<{ sessionId: string; userId: string; email: string; displayName: string | null }>(
    `SELECT s.id AS "sessionId", u.id AS "userId", u.email AS email, u.display_name AS "displayName"
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > now()`,
    [id]
  );
  const row = rows[0];
  if (!row) return null;
  await db.query("UPDATE sessions SET last_seen_at = now() WHERE id = $1", [id]);
  return {
    sessionId: row.sessionId,
    user: { id: row.userId, email: row.email, displayName: row.displayName }
  };
}

export function requireAuth(db: QueryExecutor, config: AppConfig) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const auth = await authenticateRequest(db, config, request);
    if (!auth) {
      reply.code(401).send({ error: "unauthenticated" });
      return;
    }
    (request as AuthedRequest).auth = auth;
  };
}

export function getAuth(request: FastifyRequest): AuthInfo {
  const auth = (request as AuthedRequest).auth;
  if (!auth) throw new Error("Authentication context missing");
  return auth;
}

async function findOrCreateOidcUser(
  db: QueryExecutor,
  subject: string,
  email: string,
  displayName: string | null
): Promise<AuthUser> {
  const existing = await db.query<{ id: string; email: string; displayName: string | null }>(
    'SELECT id, email, display_name AS "displayName" FROM users WHERE oidc_subject = $1',
    [subject]
  );
  if (existing[0]) {
    await db.query(
      "UPDATE users SET email = $2, display_name = COALESCE($3, display_name), updated_at = now() WHERE id = $1",
      [existing[0].id, email, displayName]
    );
    return { id: existing[0].id, email, displayName: displayName ?? existing[0].displayName };
  }
  const id = "usr_" + randomBytes(12).toString("hex");
  await db.query(
    "INSERT INTO users (id, oidc_subject, email, display_name) VALUES ($1, $2, $3, $4)",
    [id, subject, email, displayName]
  );
  return { id, email, displayName };
}

async function findOrCreateDevUser(db: QueryExecutor): Promise<AuthUser> {
  const existing = await db.query<{ id: string; email: string; displayName: string | null }>(
    'SELECT id, email, display_name AS "displayName" FROM users WHERE id = $1 OR oidc_subject = $2 LIMIT 1',
    [DEMO_USER_ID, DEV_SUBJECT]
  );
  if (existing[0]) {
    return { id: existing[0].id, email: existing[0].email, displayName: existing[0].displayName };
  }
  await db.query(
    "INSERT INTO users (id, oidc_subject, email, display_name) VALUES ($1, $2, $3, $4)",
    [DEMO_USER_ID, DEV_SUBJECT, DEMO_USER_EMAIL, DEMO_USER_NAME]
  );
  return { id: DEMO_USER_ID, email: DEMO_USER_EMAIL, displayName: DEMO_USER_NAME };
}

function stringClaim(claims: Record<string, unknown>, key: string): string | null {
  const value = claims[key];
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

async function getOidcConfiguration(config: AppConfig): Promise<oidc.Configuration> {
  if (!config.oidc) throw new Error("OIDC is not configured");
  // Production must use HTTPS for both discovery and token/JWKS calls. Local
  // development and tests may point at a plain-HTTP IdP on the LAN.
  const options = config.isProduction ? undefined : { execute: [oidc.allowInsecureRequests] };
  return oidc.discovery(
    new URL(config.oidc.issuer),
    config.oidc.clientId,
    config.oidc.clientSecret,
    undefined,
    options
  );
}

export function registerAuthRoutes(app: FastifyInstance, db: Db, config: AppConfig): void {
  app.get("/api/auth/config", async () => ({
    mode: config.authMode,
    providerName: config.oidc?.providerName ?? "Local development login",
    appName: config.appName
  }));

  app.get("/api/auth/login", async (request, reply) => {
    if (config.authMode === "dev") {
      reply.header("location", config.appUrl + "/");
      return reply.code(302).send();
    }
    if (!config.oidc) {
      return reply.code(503).send({ error: "oidc_not_configured" });
    }
    try {
      const oidcConfig = await getOidcConfiguration(config);
      const codeVerifier = oidc.randomPKCECodeVerifier();
      const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      await db.query("DELETE FROM oidc_states WHERE expires_at < now()");
      await db.query(
        "INSERT INTO oidc_states (state, nonce, code_verifier, redirect_uri, expires_at) VALUES ($1, $2, $3, $4, $5::timestamptz)",
        [state, nonce, codeVerifier, config.oidc.redirectUri, new Date(Date.now() + 10 * 60 * 1000).toISOString()]
      );
      const url = oidc.buildAuthorizationUrl(oidcConfig, {
        redirect_uri: config.oidc.redirectUri,
        scope: config.oidc.scopes,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        state,
        nonce
      });
      reply.header("location", url.href);
      return reply.code(302).send();
    } catch (error) {
      request.log.error({ err: error }, "OIDC login initialization failed");
      reply.header("location", config.appUrl + "/?auth=unavailable");
      return reply.code(302).send();
    }
  });

  app.get("/api/auth/callback", async (request, reply) => {
    if (!config.oidc || config.authMode !== "oidc") {
      return reply.code(404).send({ error: "not_found" });
    }
    const query = request.query as Record<string, unknown>;
    const state = typeof query.state === "string" ? query.state : null;
    const oauthError = typeof query.error === "string" ? query.error : null;
    if (!state || oauthError) {
      request.log.warn({ oauthError }, "OIDC callback missing state or returned an error");
      reply.header("location", config.appUrl + "/?auth=failed");
      return reply.code(302).send();
    }

    const rows = await db.query<{ state: string; nonce: string; codeVerifier: string; redirectUri: string }>(
      'SELECT state, nonce, code_verifier AS "codeVerifier", redirect_uri AS "redirectUri" FROM oidc_states WHERE state = $1 AND expires_at > now()',
      [state]
    );
    const pending = rows[0];
    await db.query("DELETE FROM oidc_states WHERE state = $1", [state]);
    if (!pending) {
      reply.header("location", config.appUrl + "/?auth=failed");
      return reply.code(302).send();
    }

    try {
      const oidcConfig = await getOidcConfiguration(config);
      const currentUrl = new URL(pending.redirectUri);
      for (const [key, value] of Object.entries(query)) {
        if (typeof value === "string") currentUrl.searchParams.set(key, value);
      }
      const tokens = await oidc.authorizationCodeGrant(oidcConfig, currentUrl, {
        pkceCodeVerifier: pending.codeVerifier,
        expectedState: state,
        expectedNonce: pending.nonce
      });
      const rawClaims = tokens.claims();
      if (!rawClaims) throw new Error("OIDC response did not include ID token claims");
      const claims = rawClaims as unknown as Record<string, unknown>;
      const subject = stringClaim(claims, "sub");
      const email = stringClaim(claims, "email")?.toLowerCase() ?? null;
      const emailVerified = claims.email_verified;
      if (!subject || !email) throw new Error("OIDC claims are missing sub or email");
      if (emailVerified === false) throw new Error("OIDC email is not verified");
      if (email !== config.allowedEmail) {
        await recordAudit(db, { action: "auth.denied", targetType: "user", metadata: { email } });
        request.log.warn({ email }, "OIDC login denied by ALLOWED_EMAIL");
        reply.header("location", config.appUrl + "/?auth=denied");
        return reply.code(302).send();
      }
      const displayName = stringClaim(claims, "name") ?? stringClaim(claims, "preferred_username") ?? email;
      const user = await findOrCreateOidcUser(db, subject, email, displayName);
      const session = await createSession(db, config, user.id);
      setSessionCookie(reply, session.token, config);
      await recordAudit(db, { userId: user.id, action: "auth.login", metadata: { method: "oidc" } });
      reply.header("location", config.appUrl + "/");
      return reply.code(302).send();
    } catch (error) {
      request.log.error({ err: error }, "OIDC callback failed");
      reply.header("location", config.appUrl + "/?auth=failed");
      return reply.code(302).send();
    }
  });

  app.post("/api/auth/dev-login", async (request, reply) => {
    if (config.authMode !== "dev") {
      return reply.code(404).send({ error: "not_found" });
    }
    const user = await findOrCreateDevUser(db);
    const session = await createSession(db, config, user.id);
    setSessionCookie(reply, session.token, config);
    await recordAudit(db, { userId: user.id, action: "auth.login", metadata: { method: "dev" } });
    return reply.send({ user });
  });

  app.post("/api/auth/logout", { preHandler: requireAuth(db, config) }, async (request, reply) => {
    const auth = getAuth(request);
    await db.query("DELETE FROM sessions WHERE id = $1", [auth.sessionId]);
    clearSessionCookie(reply, config);
    await recordAudit(db, { userId: auth.user.id, action: "auth.logout" });
    return reply.code(204).send();
  });

  app.get("/api/auth/me", async (request, reply) => {
    const auth = await authenticateRequest(db, config, request);
    if (!auth) return reply.code(401).send({ error: "unauthenticated" });
    return reply.send({ user: auth.user });
  });
}
