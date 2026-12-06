import { describe, expect, it } from "vitest";
import { MIN_FILL_MS, allowedHosts, checkFields, contactBody, contactSubject, readFields } from "../src/worker/contact-rules.js";
import { buildSiteInput, siteFiles } from "../src/site/build.js";

function form(over: Record<string, string> = {}): FormData {
  const f = new FormData();
  const base: Record<string, string> = {
    name: "Ada Lovelace",
    email: "ada@example.com",
    message: "Is Condor usable in a lease?",
    website: "",
    elapsed: String(MIN_FILL_MS + 5000),
    "cf-turnstile-response": "token",
  };
  for (const [k, v] of Object.entries({ ...base, ...over })) f.append(k, v);
  return f;
}

describe("contact form checks", () => {
  it("accepts a normal message", () => {
    expect(checkFields(readFields(form()))).toEqual({ ok: true });
  });

  it("silently drops honeypot and too-fast submissions", () => {
    expect(checkFields(readFields(form({ website: "http://spam.example" })))).toMatchObject({ ok: false, silent: true });
    expect(checkFields(readFields(form({ elapsed: "800" })))).toMatchObject({ ok: false, silent: true });
    expect(checkFields(readFields(form({ elapsed: "" })))).toMatchObject({ ok: false, silent: true });
  });

  it("rejects bad addresses, including header injection attempts", () => {
    for (const email of ["", "nope", "a@b", "a b@example.com", "x@example.com\r\nBcc: victim@example.com", "<x@example.com>"]) {
      expect(checkFields(readFields(form({ email })))).toMatchObject({ ok: false, silent: false });
    }
  });

  it("strips control characters from the name and limits sizes", () => {
    const f = readFields(form({ name: "Eve\r\nBcc: x@example.com" }));
    expect(f.name).not.toMatch(/[\r\n]/);
    expect(checkFields(readFields(form({ message: "hi" })))).toMatchObject({ ok: false });
    expect(checkFields(readFields(form({ message: "x".repeat(5001) })))).toMatchObject({ ok: false });
    expect(checkFields(readFields(form({ name: "x".repeat(101) })))).toMatchObject({ ok: false });
  });

  it("requires the Turnstile token", () => {
    expect(checkFields(readFields(form({ "cf-turnstile-response": "" })))).toMatchObject({ ok: false, silent: false });
  });

  it("allows posts only from the matching site", () => {
    expect(allowedHosts("production")).toEqual(["uscondor.org"]);
    expect(allowedHosts("staging")).toEqual(["staging.uscondor.org"]);
  });

  it("writes a readable email", () => {
    const f = readFields(form());
    expect(contactSubject(f)).toBe("Condor contact: Ada Lovelace");
    const body = contactBody(f, { country: "US", environment: "production" });
    expect(body).toContain("From: Ada Lovelace <ada@example.com>");
    expect(body).toContain("Is Condor usable in a lease?");
    expect(body).toContain("uscondor.org");
  });
});

describe("contact section on the page", () => {
  const args = {
    today: "2026-11-30",
    generatedAt: "2026-11-30T13:50:00Z",
    environment: "production",
    launchDate: null,
    repoUrl: "https://github.com/cornishe/uscondor",
    daily: [{ date: "2026-11-30", condor: "33.0000", raw: 33, status: "reconstructed" as const }, { date: "1913-01-01", condor: "1.0000", raw: 1, status: "reconstructed" as const }],
    periods: [
      { month: "2026-10", cpiRefMonth: "2026-08", cpiValue: 320, target: 32.9 },
      { month: "2026-11", cpiRefMonth: "2026-09", cpiValue: 321, target: 33 },
    ],
    revisions: [],
  };

  it("is hidden until a site key is configured", async () => {
    const html = (await siteFiles(buildSiteInput(args), null))[0]!.body;
    expect(html).not.toContain('id="contact"');
    expect(html).not.toContain("challenges.cloudflare.com");
  });

  it("shows the form, honeypot and site key when configured", async () => {
    const html = (await siteFiles(buildSiteInput({ ...args, turnstileSiteKey: "0x4AAAAAAA-test" }), null))[0]!.body;
    expect(html).toContain('<a href="#contact">Contact</a>');
    expect(html).toContain('action="/api/contact"');
    expect(html).toContain('name="website"');
    expect(html).toContain('data-sitekey="0x4AAAAAAA-test"');
  });
});
