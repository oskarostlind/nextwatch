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
    await card.getByRole("button", { name: exact(t("discover.addToWatchlist")) }).click();
    expect((await save).ok()).toBe(true);
    const saved = card.getByRole("button", { name: exact(t("discover.inWatchlist")) });
    await expect(saved).toBeVisible();
    await expect(saved).toBeDisabled();

    // Regissören → kortet stängs och Discover filtrerar på personen.
    const filtered = page.waitForResponse((r) => {
      const u = new URL(r.url());
      return u.pathname === "/api/tmdb/discover" && u.searchParams.has("with_people");
    });
    await director.click();
    await filtered;
    await expect(card).toBeHidden();
    await expect(page.getByRole("button", { name: t("discover.removePerson", { name: "Christopher Nolan" }) })).toBeVisible();
  });
});
