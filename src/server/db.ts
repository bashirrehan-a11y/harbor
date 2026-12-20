import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";

export interface QueryExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string): Promise<void>;
}

type Driver = "pglite" | "postgres";

class PgExecutor implements QueryExecutor {
  readonly client: pg.Pool | pg.PoolClient;

  constructor(client: pg.Pool | pg.PoolClient) {
    this.client = client;
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.client.query(sql, params);
    return result.rows as T[];
  }

  async exec(sql: string): Promise<void> {
    await this.client.query(sql);
  }
}

interface PgliteLike {
  query: PGlite["query"];
  exec: PGlite["exec"];
}

class PgliteExecutor implements QueryExecutor {
  readonly client: PGlite | PgliteLike;

  constructor(client: PGlite | PgliteLike) {
    this.client = client;
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.client.query<T>(sql, params);
    return result.rows as T[];
  }

  async exec(sql: string): Promise<void> {
    await this.client.exec(sql);
  }
}

export interface DbOptions {
  databaseUrl: string | null;
  pgliteDir: string;
}

export class Db implements QueryExecutor {
  readonly driver: Driver;
  private readonly pgPool: pg.Pool | null;
  private readonly pglite: PGlite | null;

  private constructor(driver: Driver, pgPool: pg.Pool | null, pglite: PGlite | null) {
    this.driver = driver;
    this.pgPool = pgPool;
    this.pglite = pglite;
  }

  static async open(options: DbOptions): Promise<Db> {
    if (options.databaseUrl) {
      const pool = new pg.Pool({
        connectionString: options.databaseUrl,
        max: 10,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 10_000
      });
      await pool.query("SELECT 1");
      return new Db("postgres", pool, null);
    }

    let dir = options.pgliteDir.trim();
    if (dir === "") dir = "memory://";
    if (dir !== "memory://") {
      fs.mkdirSync(path.resolve(dir), { recursive: true });
    }
    const pglite = new PGlite(dir);
    await pglite.waitReady;
    return new Db("pglite", null, pglite);
  }

  private executor(): QueryExecutor {
    if (this.driver === "postgres") return new PgExecutor(this.pgPool as pg.Pool);
    return new PgliteExecutor(this.pglite as PGlite);
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.executor().query<T>(sql, params);
  }

  async exec(sql: string): Promise<void> {
    return this.executor().exec(sql);
  }

  async transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
    if (this.driver === "pglite") {
      const pglite = this.pglite as PGlite;
      return pglite.transaction(async (tx) => fn(new PgliteExecutor(tx)));
    }

    const pool = this.pgPool as pg.Pool;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(new PgExecutor(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    if (this.driver === "postgres") {
      await (this.pgPool as pg.Pool).end();
    } else {
      await (this.pglite as PGlite).close();
    }
  }
}
