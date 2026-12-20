import fs from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import type { AppConfig } from "./config.ts";
import type { Db } from "./db.ts";
import { registerAuthRoutes } from "./auth.ts";
import { registerFinanceRoutes } from "./routes/finance.ts";
import { registerAdvisorRoutes } from "./routes/advisor.ts";
import { registerConnectionRoutes } from "./routes/connections.ts";
import type { PlaidService } from "./plaid/service.ts";
import type { SnapTradeService } from "./snaptrade/service.ts";
import type { AdvisorRunner } from "../advisor/runner.ts";
import { createAdvisorRunner } from "../advisor/runner.ts";

export interface BuildAppOptions {
  db: Db;
  config: AppConfig;
  staticDir?: string | null;
  plaid?: PlaidService | null;
  snapTrade?: SnapTradeService | null;
  advisorRunner?: AdvisorRunner;
}

function normalizeOrigin(value: string): string {
  return value.replace(/\/+$/, "");
}

function checkCsrf(request: FastifyRequest, config: AppConfig): boolean {
  if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return true;
  if (!request.url.startsWith("/api/")) return true;
  const requestedWith = request.headers["x-requested-with"];
  if (requestedWith !== "harbor") return false;
  const origin = request.headers.origin;
  if (origin && !config.allowedOrigins.map(normalizeOrigin).includes(normalizeOrigin(origin))) return false;
  return true;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { db, config } = options;
  const app = Fastify({
    logger:
      config.nodeEnv === "test"
        ? false
        : {
            level: config.logLevel,
            redact: ["req.headers.authorization", "req.headers.cookie", "res.headers['set-cookie']"]
          },
    bodyLimit: 2_500_000,
    trustProxy: config.isProduction
  });

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"]
      }
    },
    hsts: config.cookieSecure ? { maxAge: 15552000, includeSubDomains: false } : false,
    referrerPolicy: { policy: "no-referrer" }
  });
  await app.register(rateLimit, { global: false });

  app.addHook("onRequest", async (request: FastifyRequest, reply: FastifyReply) => {
    if (!checkCsrf(request, config)) {
      return reply.code(403).send({ error: "csrf_check_failed", message: "Request origin or CSRF header was not accepted." });
    }
  });

  app.addHook("onSend", async (request: FastifyRequest, reply: FastifyReply, payload) => {
    if (request.url.startsWith("/api/")) {
      reply.header("cache-control", "no-store");
    }
    return payload;
  });

  app.get("/api/health", async (request, reply) => {
    const base = {
      service: config.appName,
      time: new Date().toISOString(),
      database: db.driver,
      advisorMode: config.advisorService.url ? "remote" : "in-process"
    };
    try {
      await db.query("SELECT 1");
      return { status: "ok", ...base };
    } catch (error) {
      request.log.error(
        { code: error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined },
        "Health check database probe failed"
      );
      return reply.code(503).send({ status: "unavailable", ...base });
    }
  });

  registerAuthRoutes(app, db, config);
  registerFinanceRoutes(app, db, config);
  registerConnectionRoutes(app, db, config, options.plaid ?? null, options.snapTrade ?? null);
  registerAdvisorRoutes(app, db, config, options.advisorRunner ?? createAdvisorRunner(db, config));

  const staticDir = options.staticDir === undefined ? path.resolve(process.cwd(), "dist/public") : options.staticDir;
  const hasUi = Boolean(staticDir && fs.existsSync(path.join(staticDir, "index.html")));
  if (hasUi && staticDir) {
    await app.register(fastifyStatic, {
      root: staticDir,
      prefix: "/",
      index: ["index.html"]
    });
  }

  app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    if (request.url.startsWith("/api/")) {
      return reply.code(404).send({ error: "not_found" });
    }
    if (hasUi && request.method === "GET") {
      return reply.type("text/html").sendFile("index.html");
    }
    return reply.code(404).send({ error: "not_found" });
  });

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    const statusCode = typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
    request.log.error({ err: error }, "Unhandled request error");
    if (statusCode >= 500) {
      return reply.code(500).send({ error: "internal_error", message: "Unexpected server error" });
    }
    return reply.code(statusCode).send({ error: "request_failed", message: error.message });
  });

  return app;
}
