/**
 * Raderar körningens gäst (cascade tar profil, watchlist, betyg m.m.), så att
 * inget ligger kvar i den delade databasen. Körs även när testerna fallerat.
 */
import { test as teardown, expect, prepareContext } from "./fixtures";
import { GUEST_STATE, requireBaseUrl } from "./env";
import { existsSync } from "node:fs";

teardown("radera gäst", async ({ browser }) => {
  if (!existsSync(GUEST_STATE)) return;
  const context = await browser.newContext({ baseURL: requireBaseUrl(), storageState: GUEST_STATE });
  await prepareContext(context);
  const res = await context.request.post("/api/user/delete");
  expect(res.ok(), await res.text()).toBeTruthy();
  await context.close();
});
