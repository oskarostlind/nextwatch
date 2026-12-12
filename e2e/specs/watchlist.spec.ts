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
    const list = waitForApi(page, "/api/tmdb/discover", { type: "movie" });
    await page.goto("/discover");
    const j = (await (await list).json()) as { items: { id: number; title: string }[] };
    // Hoppa över titlar som redan finns från filmkort-specen (Inception).
    const item = j.items.find((x) => x.title !== "Inception");
    expect(item, "Discover gav minst en titel").toBeTruthy();
    saved = item!;

    const poster = page.getByTitle(saved.title, { exact: true });
    await expect(poster).toBeVisible();
    const card = poster.locator("..");

    const req = waitForApi(page, "/api/watchlist/like", {}, "POST");
    await card.getByRole("button", { name: exact(t("discover.addToWatchlist")) }).click();
    const res = await req;
    expect(res.ok()).toBe(true);
    expect(res.request().postDataJSON()).toMatchObject({ tmdbId: saved.id, mediaType: "movie" });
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
