/**
 * Discover: lista, Film/Serier, filterarket (sortering + genre) med chips,
 * sökning på titel och person.
 */
import { test, expect, waitForApi } from "../fixtures";
import { t, exact, startsWith, contains } from "../i18n";

type DiscoverResp = { ok: boolean; items: { id: number; title: string }[] };

test.describe("Discover", () => {
  test("listan laddar och Film/Serier byter typ", async ({ page }) => {
    const first = waitForApi(page, "/api/tmdb/discover", { type: "movie" });
    await page.goto("/discover");
    const j = (await (await first).json()) as DiscoverResp;
    expect(j.ok).toBe(true);
    expect(j.items.length).toBeGreaterThan(0);
    await expect(page.getByTitle(j.items[0].title, { exact: true })).toBeVisible();

    const series = page.getByRole("button", { name: exact(t("filters.series")) });
    const tv = waitForApi(page, "/api/tmdb/discover", { type: "tv" });
    await series.click();
    const tj = (await (await tv).json()) as DiscoverResp;
    expect(tj.items.length).toBeGreaterThan(0);
    await expect(series).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTitle(tj.items[0].title, { exact: true })).toBeVisible();
  });

  test("filterarket: genre och sortering blir chips som går att ta bort", async ({ page }) => {
    await page.goto("/discover");
    const filterBtn = page.getByRole("button", { name: startsWith(t("discover.filter")) });
    await filterBtn.click();

    const sheet = page.getByRole("dialog", { name: t("discover.filterTitle") });
    await expect(sheet).toBeVisible();

    // Genre: Komedi (TMDB 35). Ändringar i arket gäller direkt.
    const comedy = waitForApi(page, "/api/tmdb/discover", { with_genres: "35" });
    await sheet.getByRole("button", { name: exact(t("genres.Komedi")) }).click();
    expect(((await (await comedy).json()) as DiscoverResp).ok).toBe(true);

    // Sortering: Högst betyg.
    const topRated = waitForApi(page, "/api/tmdb/discover", { sort_by: "vote_average.desc" });
    await sheet.getByRole("button", { name: exact(t("filters.sort.topRated")) }).click();
    expect(((await (await topRated).json()) as DiscoverResp).ok).toBe(true);

    await sheet.getByRole("button", { name: exact(t("discover.filterShow")) }).click();
    await expect(sheet).toBeHidden();

    const removeComedy = page.getByRole("button", { name: t("discover.removeFilter", { name: t("genres.Komedi") }) });
    const removeSort = page.getByRole("button", {
      name: t("discover.removeFilter", { name: t("filters.sort.topRated") }),
    });
    await expect(removeComedy).toBeVisible();
    await expect(removeSort).toBeVisible();
    await expect(filterBtn).toContainText("2");

    // Ta bort genre-chipet → listan hämtas utan genre.
    const noGenre = page.waitForResponse((res) => {
      const u = new URL(res.url());
      return u.pathname === "/api/tmdb/discover" && !u.searchParams.has("with_genres");
    });
    await removeComedy.click();
    await noGenre;
    await expect(removeComedy).toHaveCount(0);
    await expect(filterBtn).toContainText("1");

    // "Rensa" i arket tar bort resten.
    await filterBtn.click();
    await sheet.getByRole("button", { name: exact(t("discover.filterClear")) }).click();
    await sheet.getByRole("button", { name: exact(t("discover.filterShow")) }).click();
    await expect(removeSort).toHaveCount(0);
  });

  test("tjänstefiltret går ihop med högst betyg", async ({ page }) => {
    await page.goto("/discover");
    const filterBtn = page.getByRole("button", { name: startsWith(t("discover.filter")) });
    await filterBtn.click();
    const sheet = page.getByRole("dialog", { name: t("discover.filterTitle") });

    await sheet.getByRole("button", { name: exact(t("filters.sort.topRated")) }).click();
    const both = waitForApi(page, "/api/tmdb/discover", { services: "netflix", sort_by: "vote_average.desc" });
    await sheet.getByRole("button", { name: exact("Netflix") }).click();
    const j = (await (await both).json()) as DiscoverResp;
    expect(j.items.length).toBeGreaterThan(0);
    await sheet.getByRole("button", { name: exact(t("discover.filterShow")) }).click();

    const removeNetflix = page.getByRole("button", { name: t("discover.removeFilter", { name: "Netflix" }) });
    await expect(removeNetflix).toBeVisible();
    await expect(filterBtn).toContainText("2");
    await expect(page.getByTitle(j.items[0].title, { exact: true }).first()).toBeVisible();
    await removeNetflix.click();
    await expect(removeNetflix).toHaveCount(0);
  });

  test("varje tjänst ger egna träffar i Sverige", async ({ page, context }) => {
    // CI kör från USA: lås regionen, annars prövas fel katalog.
    await page.goto("/discover");
    const { origin } = new URL(page.url());
    await context.addCookies([{ name: "nw_region", value: "SE", url: origin }]);
    const ids = async (service: string) => {
      const r = await page.request.get(`/api/tmdb/discover?type=tv&services=${service}`);
      return ((await r.json()) as DiscoverResp).items.map((i) => i.id).join(",");
    };
    const services = ["netflix", "disney-plus", "prime-video", "max", "viaplay", "apple-tv-plus", "skyshowtime", "svt-play", "tv4-play"];
    const lists = await Promise.all(services.map(ids));
    services.forEach((s, i) => expect.soft(lists[i], s).not.toBe(""));
    expect(new Set(lists).size).toBe(services.length);
  });

  test("titelsökning visar träffar", async ({ page }) => {
    await page.goto("/discover");
    const search = page.getByRole("textbox", { name: t("discover.searchTitleOrPerson") });
    const res = waitForApi(page, "/api/tmdb/search", { q: "Inception" });
    await search.fill("Inception");
    expect((await (await res).json()).ok).toBe(true);
    await expect(page.getByTitle("Inception", { exact: true }).first()).toBeVisible();

    await page.getByRole("button", { name: t("discover.clearSearch") }).click();
    await expect(search).toHaveValue("");
  });

  test("personsök: välj en person → filtrerar på personen", async ({ page }) => {
    await page.goto("/discover");
    const search = page.getByRole("textbox", { name: t("discover.searchTitleOrPerson") });
    const people = waitForApi(page, "/api/tmdb/person-search", { q: "Christopher Nolan" });
    await search.fill("Christopher Nolan");
    const pj = (await (await people).json()) as { ok: boolean; results: { id: number; name: string }[] };
    expect(pj.results.length).toBeGreaterThan(0);
    const person = pj.results[0];

    await expect(page.getByText(exact(t("discover.peopleHeading")))).toBeVisible();
    const filtered = waitForApi(page, "/api/tmdb/discover", { with_people: String(person.id) });
    // Avataren kan ge initialer före namnet i knappens namn — matcha på "innehåller".
    await page.getByRole("button", { name: contains(person.name) }).first().click();

    const fj = (await (await filtered).json()) as DiscoverResp;
    expect(fj.items.length).toBeGreaterThan(0);
    // Personen ligger som chip i sökfältet, och fältet töms.
    const removePerson = page.getByRole("button", { name: t("discover.removePerson", { name: person.name }) });
    await expect(removePerson).toBeVisible();
    await expect(search).toHaveValue("");
    await expect(page.getByTitle(fj.items[0].title, { exact: true })).toBeVisible();

    const unfiltered = page.waitForResponse((r) => {
      const u = new URL(r.url());
      return u.pathname === "/api/tmdb/discover" && !u.searchParams.has("with_people");
    });
    await removePerson.click();
    await unfiltered;
    await expect(removePerson).toHaveCount(0);
  });
});
