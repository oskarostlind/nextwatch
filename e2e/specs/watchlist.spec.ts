/**
 * Watchlist: spara från Discovers kort (bokmärket), syns i Watchlist, typ-
 * filtret, och ta bort. Testerna i filen bygger på varandra (serial).
 */
import { test, expect, waitForApi } from "../fixtures";
import { t, exact } from "../i18n";

test.describe.configure({ mode: "serial" });

let saved: { id: number; title: string } | null = null;

test.describe("Watchlist", () => {
  test("bokmärket på Discover-kortet sparar titeln", async ({ page }) => {
    // En känd titel via sökningen: Discovers topplista kan vara vad som helst
    // (och titlar utan svensk översättning kan heta olika på olika sidor).
    await page.goto("/discover");
    const res = waitForApi(page, "/api/tmdb/search", { q: "Interstellar" });
    await page.getByRole("textbox", { name: t("discover.searchTitleOrPerson") }).fill("Interstellar");
    const j = (await (await res).json()) as { results: { id: number; title?: string; name?: string }[] };
    const hit = j.results.find((x) => (x.title ?? x.name) === "Interstellar");
    expect(hit, "sökningen hittar Interstellar").toBeTruthy();
    saved = { id: hit!.id, title: "Interstellar" };

    const poster = page.getByTitle(saved.title, { exact: true }).first();
    await expect(poster).toBeVisible();
    const card = poster.locator("..");

    const req = waitForApi(page, "/api/watchlist/like", {}, "POST");
    await card.getByRole("button", { name: exact(t("discover.addToWatchlist")) }).click();
    const like = await req;
    expect(like.ok()).toBe(true);
    expect(like.request().postDataJSON()).toMatchObject({ tmdbId: saved.id, mediaType: "movie" });
    await expect(card.getByRole("button", { name: exact(t("discover.inWatchlist")) })).toBeDisabled();
  });

  test("titeln syns i Watchlist, typfiltret och borttagning fungerar", async ({ page }) => {
    test.skip(!saved, "föregående test sparade ingen titel");
    const title = saved!.title;

    const list = waitForApi(page, "/api/watchlist/list", {}, "POST");
    await page.goto("/watchlist");
    expect((await list).ok()).toBe(true);

    await expect(page.getByRole("button", { name: exact(t("watchlist.tabWatchlist")) })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const grid = page.locator('[data-tour="watchlist-grid"]');
    const card = grid.locator(":scope > div").filter({ hasText: title });
    await expect(card).toHaveCount(1);

    // Bara filmer sparade → Serier visar tipset att byta tillbaka.
    await page.getByRole("button", { name: exact(t("filters.series")) }).click();
    await expect(page.getByText(t("watchlist.emptyTvHasMovies"))).toBeVisible();
    await page.getByRole("button", { name: exact(t("filters.movies")) }).click();
    await expect(card).toHaveCount(1);

    const remove = waitForApi(page, "/api/watchlist/remove", {}, "POST");
    await card.getByRole("button", { name: t("watchlist.removeFromWatchlist") }).click();
    expect((await remove).ok()).toBe(true);
    await expect(card).toHaveCount(0);

    // Borttagningen håller efter omladdning.
    const again = waitForApi(page, "/api/watchlist/list", {}, "POST");
    await page.reload();
    await again;
    await expect(grid.locator(":scope > div").filter({ hasText: title })).toHaveCount(0);
  });
});
