/**
 * Condor Worker entry point. The daily cron does the real work; the site is
 * served as static files from R2. The Worker sees only two kinds of request,
 * through routes limited to their paths: the contact form (POST /api/contact)
 * and BLS replies relayed by the bls-relay GitHub workflow (POST /api/ingest/bls).
 */
import { CONTACT_PATH, handleContact } from "./contact.js";
import { INGEST_PATH, handleIngest } from "./ingest.js";
import { type Env, runDaily } from "./job.js";

export type { Env };

/** Just after midnight in New York (05:05 UTC = 00:05 EST / 01:05 EDT): roll the page over to the new day. */
const SITE_ONLY_CRON = "5 5 * * *";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === CONTACT_PATH) return handleContact(request, env);
    if (path === INGEST_PATH) return handleIngest(request, env);
    return new Response("Not found", { status: 404 });
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runDaily(env, new Date(controller.scheduledTime), { pullData: controller.cron !== SITE_ONLY_CRON }).then((r) =>
        console.log(`[${env.ENVIRONMENT}] done: ${r.problems.length} problem(s), ${r.news.length} update(s)`),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
