/**
 * Condor Worker entry point. The only trigger is the daily cron; the site is
 * served as static files from R2, so the Worker never handles user requests.
 */
import { type Env, runDaily } from "./job.js";

export type { Env };

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runDaily(env, new Date(controller.scheduledTime)).then((r) =>
        console.log(`[${env.ENVIRONMENT}] done: ${r.problems.length} problem(s), ${r.news.length} update(s)`),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
