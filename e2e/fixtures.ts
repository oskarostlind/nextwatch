/**
 * Gemensamma fixtures: varje sida får språket låst till svenska och alla
 * analys-/trattanrop blockerade (testkörningar mot previewn delar databas med
 * produktionen och får inte synas i /admin → Tratt/Källor).
 */
import { test as base, expect, type BrowserContext, type Page, type Response } from "@playwright/test";
import { BASE_URL } from "./env";

/** Anrop som bara mäter — besvaras lokalt med 204 och når aldrig servern. */
const BLOCKED = [
  /\/api\/track\//,
  /\/_vercel\/insights\//,
  /\/_vercel\/speed-insights\//,
  /googlesyndication\.com|doubleclick\.net|google-analytics\.com|googletagmanager\.com/,
  /connect\.facebook\.net/,
];

export async function prepareContext(context: BrowserContext) {
  await context.addCookies([{ name: "nw_lang", value: "sv", url: BASE_URL }]);
  await context.route(
    (url) => BLOCKED.some((rx) => rx.test(url.href)),
    (route) => route.fulfill({ status: 204, body: "" }),
  );
}

export const test = base.extend({
  context: async ({ context }, provide) => {
    await prepareContext(context);
    await provide(context);
  },
});

export { expect };

/** Väntar på nästa svar från en API-väg (sökväg + valfria query-krav). */
export function waitForApi(
  page: Page,
  path: string,
  params: Record<string, string> = {},
  method = "GET",
): Promise<Response> {
  return page.waitForResponse((res) => {
    const url = new URL(res.url());
    if (url.pathname !== path || res.request().method() !== method) return false;
    return Object.entries(params).every(([k, v]) => url.searchParams.get(k) === v);
  });
}
