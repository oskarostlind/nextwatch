/**
 * Grupp: skapa → medlemsraden visar platshållarnamnet "Gäst" på användarens
 * språk → Lämna kräver bekräftelse → hemfliken är solo igen (PR 92: gruppläget
 * hängde kvar efter Lämna tills omladdning).
 *
 * Coach-genomgångarna markeras som sedda (legacy-nyckeln) och konto-puffen
 * stängs, så att de inte ligger över knapparna.
 */
import { test, expect, waitForApi } from "../fixtures";
import { t, exact } from "../i18n";

test.describe("Grupp", () => {
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(() => {
      try {
        localStorage.setItem("nw_guide_group_v1", "1");
      } catch {}
    });
  });

  test("skapa, gästnamn, lämna med bekräftelse, tillbaka till solo", async ({ page }) => {
    await page.goto("/group");
    const created = waitForApi(page, "/api/group/create", {}, "POST");
    await page.getByRole("button", { name: exact(t("group.createGroup")) }).click();
    expect((await created).ok()).toBe(true);

    // Konto-puffen för gäster: stäng den om den visas.
    const notNow = page.getByRole("button", { name: exact(t("guestConvert.notNow")) });
    if (await notNow.isVisible({ timeout: 3000 }).catch(() => false)) await notNow.click();

    // Egen rad: "Gäst" (platshållaren), aldrig ett påhittat namn.
    await expect(page.getByText(exact(t("common.guest"))).first()).toBeVisible();

    // Lämna kräver bekräftelse.
    await page.getByRole("button", { name: exact(t("group.leave")) }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText(t("group.leaveConfirm"));
    await confirm.getByRole("button", { name: exact(t("common.cancel")) }).click();
    await expect(confirm).toBeHidden();

    await page.getByRole("button", { name: exact(t("group.leave")) }).click();
    const left = waitForApi(page, "/api/group/leave", {}, "POST");
    await page.getByRole("alertdialog").getByRole("button", { name: exact(t("group.leaveConfirmYes")) }).click();
    expect((await left).ok()).toBe(true);
    await expect(page.getByRole("button", { name: exact(t("group.createGroup")) })).toBeVisible();

    // Hemfliken är solo: Film/Serier-filtret syns (gruppleken har det inte).
    await page.goto("/swipe");
    await expect(page.getByRole("button", { name: exact(t("swipe.filterTv")) }).first()).toBeVisible();
    await expect(page.getByText(t("swipe.groupLabel"))).toHaveCount(0);
  });
});
