export function isoTimestamp(column: string): string {
  return "CASE WHEN " + column + " IS NULL THEN NULL ELSE to_char(" + column + " AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\".\"MS\"Z\"') END";
}
