/**
 * Condor Worker entry point. The daily cron does the real work; the site is
 * served as static files from R2. The only visitor request the Worker sees is
 * the contact form (POST /api/contact), via a route limited to that path.
 */
import { CONTACT_PATH, handleContact } from "./contact.js";
import { type Env, runDaily } from "./job.js";

export type { Env };

/** Just after midnight in New York (05:05 UTC = 00:05 EST / 01:05 EDT): roll the page over to the new day. */
const SITE_ONLY_CRON = "5 5 * * *";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname === CONTACT_PATH) return handleContact(request, env);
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
