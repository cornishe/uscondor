/**
 * Condor Worker. Phase 4: infrastructure only. The scheduled handler records a
 * heartbeat so the cron, D1 binding and deploy pipeline can be verified end to
 * end. Phase 5 replaces it with the real daily job.
 */
export interface Env {
  DB: D1Database;
  RAW: R2Bucket;
  SITE: R2Bucket;
  ENVIRONMENT: string;
  BLS_API_KEY?: string;
  FRED_API_KEY?: string;
}

export default {
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const now = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO state (key, value, updated_at) VALUES ('heartbeat', ?1, ?1) " +
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
      .bind(now)
      .run();
    console.log(`[${env.ENVIRONMENT}] heartbeat ${now}`);
  },
} satisfies ExportedHandler<Env>;
