import type { QueryExecutor } from "./db.ts";

export interface AuditInput {
  userId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
}

export async function recordAudit(db: QueryExecutor, input: AuditInput): Promise<void> {
  await db.query(
    `INSERT INTO audit_events (user_id, action, target_type, target_id, metadata)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [input.userId ?? null, input.action, input.targetType ?? null, input.targetId ?? null, JSON.stringify(input.metadata ?? {})]
  );
}
