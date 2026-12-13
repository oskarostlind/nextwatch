/**
 * Filmkortet (TitleDetailCard) från Discover: öppnas, watchlist-knappen
 * sparar, och regissören går att klicka för att filtrera på personen.
 */
import { test, expect, waitForApi } from "../fixtures";
import { t, exact, startsWith } from "../i18n";

test.describe("Filmkort", () => {
  test("öppna kortet, spara i watchlist, filtrera på regissören", async ({ page }) => {
    await page.goto("/discover");
    const search = page.getByRole("textbox", { name: t("discover.searchTitleOrPerson") });
    const res = waitForApi(page, "/api/tmdb/search", { q: "Inception" });
    await search.fill("Inception");
    await res;

    await page.getByTitle("Inception", { exact: true }).first().click();
    const card = page.getByRole("dialog", { name: startsWith("Inception") });
    await expect(card).toBeVisible();

    // Regi-sektionen laddas asynkront (TMDB-credits).
    await expect(card.getByText(exact(t("discover.directedBy")))).toBeVisible();
    const director = card.getByRole("button", { name: /Christopher Nolan/ });
    await expect(director).toBeVisible();

    const save = waitForApi(page, "/api/watchlist/like", {}, "POST");
    await card.getByRole("button", { name: exact(t("titleCard.save")) }).click();
    expect((await save).ok()).toBe(true);
    const saved = card.getByRole("button", { name: exact(t("titleCard.saved")) });
    await expect(saved).toBeVisible();
    await expect(saved).toBeDisabled();

    // Samma knapprad som på alla andra ställen: Betygsätt, Tipsa en vän.
    await expect(card.getByRole("button", { name: exact(t("titleCard.rate")) })).toBeVisible();
    await expect(card.getByRole("button", { name: exact(t("titleCard.share")) })).toBeVisible();
    // Betygsbadgen: "★ 8.8"-format, aldrig "★ 0.0".
    await expect(card.getByText(/^★ \d\.\d$/).first()).toBeVisible();

    // Regissören → kortet stängs och Discover filtrerar på personen.
    const filtered = page.waitForResponse((r) => {
      const u = new URL(r.url());
      // Vald via "Regi": bara hens regi räknas, inte roller/manus.
      return u.pathname === "/api/tmdb/discover" && u.searchParams.has("with_people") && u.searchParams.has("directing");
    });
    await director.click();
    await filtered;
    await expect(card).toBeHidden();
    await expect(page.getByRole("button", { name: t("discover.removePerson", { name: "Christopher Nolan" }) })).toBeVisible();
  });

  test("alla regissörer syns, inte bara de två första (Four Rooms)", async ({ page }) => {
    await page.goto("/discover");
    const search = page.getByRole("textbox", { name: t("discover.searchTitleOrPerson") });
    const res = waitForApi(page, "/api/tmdb/search", { q: "Four Rooms" });
    await search.fill("Four Rooms");
    await res;

    await page.getByTitle("Four Rooms", { exact: true }).first().click();
    const card = page.getByRole("dialog", { name: startsWith("Four Rooms") });
    await expect(card).toBeVisible();
    await expect(card.getByText(exact(t("discover.directedBy")))).toBeVisible();
    // Fyra regissörer; kortet kapade förut till de två första i TMDB:s lista.
    for (const name of ["Allison Anders", "Alexandre Rockwell", "Robert Rodriguez", "Quentin Tarantino"]) {
      await expect(card.getByRole("button", { name: new RegExp(name) })).toBeVisible();
    }
  });
});
