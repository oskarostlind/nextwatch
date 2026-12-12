/**
 * Skapar EN gäst för hela körningen och sparar sessionen (storageState).
 * Gäst = samma väg som "Hoppa in som gäst": middleware myntar nw_uid och
 * POST /api/profile/guest skapar användarrad + minimal profil.
 *
 * Med VERCEL_AUTOMATION_BYPASS_SECRET satt öppnas först en bypass-URL så att
 * Vercel sätter sin bypass-cookie för preview-domänen. Hemligheten skickas
 * alltså bara till previewn, aldrig till TMDB:s bildserver m.fl.
 */
import { test as setup, expect, prepareContext } from "./fixtures";
import { BYPASS_SECRET, GUEST_STATE, requireBaseUrl } from "./env";

setup("skapa gäst", async ({ browser }) => {
  const base = requireBaseUrl();
  const context = await browser.newContext({ baseURL: base });
  await prepareContext(context);
  const page = await context.newPage();

  if (BYPASS_SECRET) {
    const qs = new URLSearchParams({
      "x-vercel-protection-bypass": BYPASS_SECRET,
      "x-vercel-set-bypass-cookie": "true",
    });
    await page.goto(`/api/version?${qs.toString()}`);
  }

  // Ger nw_uid-cookien (middleware stämplar alla besökare). Utan giltig
  // bypass hamnar vi på Vercels inloggningssida (HTML) i stället för JSON.
  const res = await page.goto("/api/version");
  const contentType = res?.headers()["content-type"] ?? "";
  expect(
    res?.status() === 200 && contentType.includes("application/json"),
    `previewn svarar inte med appen (status ${res?.status()}, ${contentType}, url ${page.url()}). ` +
      (BYPASS_SECRET
        ? "Stämmer VERCEL_AUTOMATION_BYPASS_SECRET med Vercels Protection Bypass for Automation?"
        : "Previewn verkar SSO-skyddad — stäng av Deployment Protection eller sätt VERCEL_AUTOMATION_BYPASS_SECRET."),
  ).toBe(true);
  // Rätt bygge? CI skickar med PR-commitens sha.
  const expectSha = process.env.E2E_EXPECT_SHA;
  if (expectSha) {
    const { sha } = (await res!.json()) as { sha: string };
    expect(sha, "previewn kör PR:ens commit").toBe(expectSha);
  }

  const guest = await page.request.post("/api/profile/guest");
  expect(guest.ok(), await guest.text()).toBeTruthy();

  await context.storageState({ path: GUEST_STATE });
  await context.close();
});
