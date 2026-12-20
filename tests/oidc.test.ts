import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { loadConfig } from "../src/server/config.ts";
import { buildApp } from "../src/server/app.ts";
import { openTestDb } from "./helpers.ts";

const CLIENT_ID = "harbor-test";
const CLIENT_SECRET = "client-secret-test";
const ALLOWED_EMAIL = "owner@example.com";
const TEST_KID = "harbor-test-key";
const REDIRECT_URI = "http://localhost:5173/api/auth/callback";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicJwk = {
  ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>),
  kid: TEST_KID,
  use: "sig",
  alg: "RS256"
};

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function idToken(issuer: string, nonce: string, email: string, emailVerified: boolean): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: TEST_KID }));
  const payload = base64url(JSON.stringify({
    iss: issuer,
    aud: CLIENT_ID,
    sub: "oidc-user-owner",
    email,
    email_verified: emailVerified,
    name: "Owner Example",
    preferred_username: "owner",
    nonce,
    iat: now,
    exp: now + 300
  }));
  const input = header + "." + payload;
  const signature = createSign("RSA-SHA256").update(input).sign(privateKey).toString("base64url");
  return input + "." + signature;
}

test("OIDC authorization-code flow verifies state, PKCE, nonce, signature, and email allowlist", async () => {
  const expected = {
    code: "auth-code-owner",
    nonce: "",
    codeChallenge: "",
    redirectUri: "",
    email: ALLOWED_EMAIL,
    emailVerified: true
  };
  let issuer = "";
  let tokenRequests = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
      return json(res, 200, {
        issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/jwks",
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        scopes_supported: ["openid", "email", "profile"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
        code_challenge_methods_supported: ["S256"],
        grant_types_supported: ["authorization_code"],
        claims_supported: ["sub", "email", "email_verified", "name", "nonce"]
      });
    }
    if (req.method === "GET" && url.pathname === "/jwks") {
      return json(res, 200, { keys: [publicJwk] });
    }
    if (req.method === "POST" && url.pathname === "/token") {
      tokenRequests += 1;
      const raw = await readBody(req);
      const form = new URLSearchParams(raw);
      let clientId = form.get("client_id");
      let clientSecret = form.get("client_secret");
      const authHeader = req.headers.authorization;
      if (authHeader?.startsWith("Basic ")) {
        const decoded = Buffer.from(authHeader.slice(6), "base64").toString("utf8");
        const separator = decoded.indexOf(":");
        clientId = decoded.slice(0, separator);
        clientSecret = decoded.slice(separator + 1);
      }
      const verifier = form.get("code_verifier") ?? "";
      const verifierChallenge = base64url(createHash("sha256").update(verifier).digest());
      if (
        form.get("grant_type") !== "authorization_code" ||
        form.get("code") !== expected.code ||
        form.get("redirect_uri") !== expected.redirectUri ||
        clientId !== CLIENT_ID ||
        clientSecret !== CLIENT_SECRET ||
        verifierChallenge !== expected.codeChallenge
      ) {
        return json(res, 400, { error: "invalid_grant", error_description: "bad authorization code request" });
      }
      return json(res, 200, {
        access_token: "access-token-owner",
        token_type: "Bearer",
        expires_in: 300,
        scope: "openid email profile",
        id_token: idToken(issuer, expected.nonce, expected.email, expected.emailVerified)
      });
    }
    return json(res, 404, { error: "not_found" });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock IdP did not bind a TCP port");
  issuer = "http://127.0.0.1:" + address.port;
  const db = await openTestDb();
  const config = loadConfig({
    NODE_ENV: "test",
    APP_URL: "http://localhost:5173",
    API_PORT: "8787",
    AUTH_MODE: "oidc",
    ALLOWED_EMAIL,
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_CLIENT_SECRET: CLIENT_SECRET,
    OIDC_REDIRECT_URI: REDIRECT_URI,
    OIDC_PROVIDER_NAME: "Mock Pocket ID",
    LLM_PROVIDER: "offline"
  });
  const app = await buildApp({ db, config, staticDir: null });

  try {
    const login1 = await app.inject({ method: "GET", url: "/api/auth/login" });
    assert.equal(login1.statusCode, 302);
    assert.ok(login1.headers.location, "login must redirect to the IdP");
    const authorizeUrl = new URL(String(login1.headers.location));
    assert.equal(authorizeUrl.origin, issuer);
    const state1 = authorizeUrl.searchParams.get("state");
    const challenge1 = authorizeUrl.searchParams.get("code_challenge");
    const nonce1 = authorizeUrl.searchParams.get("nonce");
    assert.ok(state1 && challenge1 && nonce1);
    expected.nonce = nonce1;
    expected.codeChallenge = challenge1;
    expected.redirectUri = authorizeUrl.searchParams.get("redirect_uri") ?? "";

    const callback1 = await app.inject({
      method: "GET",
      url: "/api/auth/callback?" + new URLSearchParams({ code: expected.code, state: state1, iss: issuer }).toString()
    });
    assert.equal(callback1.statusCode, 302, callback1.payload);
    assert.equal(callback1.headers.location, "http://localhost:5173/");
    const setCookie = callback1.headers["set-cookie"];
    const rawCookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    assert.ok(rawCookie, "a session cookie must be set");
    const cookie = rawCookie.split(";")[0];
    assert.match(cookie, /^harbor_session=/);

    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    assert.equal(me.statusCode, 200);
    const meBody = JSON.parse(me.payload) as { user: { email: string; displayName: string | null } };
    assert.equal(meBody.user.email, ALLOWED_EMAIL);
    assert.equal(meBody.user.displayName, "Owner Example");
    const users = await db.query<{ count: number; email: string }>(
      "SELECT COUNT(*)::int AS count, MIN(email) AS email FROM users WHERE oidc_subject = 'oidc-user-owner'"
    );
    assert.equal(users[0]?.count, 1);
    assert.equal(users[0]?.email, ALLOWED_EMAIL);

    // The state row is consumed; replaying the callback must not create a session.
    const replay = await app.inject({
      method: "GET",
      url: "/api/auth/callback?" + new URLSearchParams({ code: expected.code, state: state1, iss: issuer }).toString()
    });
    assert.equal(replay.headers.location, "http://localhost:5173/?auth=failed");

    // A second login for a disallowed verified email must be denied.
    const login2 = await app.inject({ method: "GET", url: "/api/auth/login" });
    const authorizeUrl2 = new URL(String(login2.headers.location));
    const state2 = authorizeUrl2.searchParams.get("state");
    const nonce2 = authorizeUrl2.searchParams.get("nonce");
    const challenge2 = authorizeUrl2.searchParams.get("code_challenge");
    assert.ok(state2 && nonce2 && challenge2);
    expected.code = "auth-code-intruder";
    expected.nonce = nonce2;
    expected.codeChallenge = challenge2;
    expected.redirectUri = authorizeUrl2.searchParams.get("redirect_uri") ?? "";
    expected.email = "intruder@example.com";
    expected.emailVerified = true;
    const denied = await app.inject({
      method: "GET",
      url: "/api/auth/callback?" + new URLSearchParams({ code: expected.code, state: state2, iss: issuer }).toString()
    });
    assert.equal(denied.statusCode, 302, denied.payload);
    assert.equal(denied.headers.location, "http://localhost:5173/?auth=denied");
    assert.equal(denied.headers["set-cookie"], undefined);

    // An allowed email that the IdP marks unverified is a hard failure.
    const login3 = await app.inject({ method: "GET", url: "/api/auth/login" });
    const authorizeUrl3 = new URL(String(login3.headers.location));
    const state3 = authorizeUrl3.searchParams.get("state");
    const nonce3 = authorizeUrl3.searchParams.get("nonce");
    const challenge3 = authorizeUrl3.searchParams.get("code_challenge");
    assert.ok(state3 && nonce3 && challenge3);
    expected.code = "auth-code-unverified";
    expected.nonce = nonce3;
    expected.codeChallenge = challenge3;
    expected.redirectUri = authorizeUrl3.searchParams.get("redirect_uri") ?? "";
    expected.email = ALLOWED_EMAIL;
    expected.emailVerified = false;
    const unverified = await app.inject({
      method: "GET",
      url: "/api/auth/callback?" + new URLSearchParams({ code: expected.code, state: state3, iss: issuer }).toString()
    });
    assert.equal(unverified.statusCode, 302, unverified.payload);
    assert.equal(unverified.headers.location, "http://localhost:5173/?auth=failed");
    assert.equal(unverified.headers["set-cookie"], undefined);

    assert.equal(tokenRequests, 3);
  } finally {
    await app.close();
    await db.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
