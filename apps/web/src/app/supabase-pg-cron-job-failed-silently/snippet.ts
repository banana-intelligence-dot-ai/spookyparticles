import { readFileSync } from "node:fs";
import path from "node:path";

/** The one copy of the SQL. The page, its test and scripts/pgcron-snippet-test.sh all read snippet.sql. */
export const SNIPPET = readFileSync(path.join(process.cwd(), "src/app/supabase-pg-cron-job-failed-silently/snippet.sql"), "utf8");

/** Puts the SQL fenced where the markdown says {{SNIPPET}}. */
export function renderAnswer(md: string): string {
  return md.replace("{{SNIPPET}}", "```sql\n" + SNIPPET.trimEnd() + "\n```");
}
