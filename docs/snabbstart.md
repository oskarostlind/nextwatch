# Snabbstart – sparade gäng ("Skapa igen")

Status: byggd 2026-11-29. Arkitekt: Fable. Backend: Sonnet. UI: Opus.
Design (facit för utseendet): canvasen "NextWatch – Skapa igen (sparade grupper)", fem skärmar. HTML-källorna ligger i `docs/snabbstart-design/*.dc.html` — läs dem, de innehåller exakta färger, mått och texter.

## Idé
Gruppen förblir tillfällig (cron raderar den efter 24 h, oförändrat). Det som sparas är en **snabbstart**: namn + vilka som ska bjudas in + en kopia av gruppinställningarna. "Starta" skapar en NY grupp med samma inställningar och bjuder in alla med push.

## Beslut
- Starta går via ett bekräftelseark ("Vilka är med ikväll?") — aldrig push på ett enda tryck.
- Snabbstartens inbjudningar gäller i 2 h (`PRESET_INVITE_TTL_MS`). Manuella inbjudningar: 5 min som förut.
- Alla i en grupp kan spara gänget hos sig (var och en äger sin egen snabbstart).
- Att spara kräver konto (inte gäst). Medlemmarna i snabbstarten får vara gäster.
- Gratis för alla. Enda premiumkopplingen är det befintliga medlemstaket (3/20, `lib/groupLimits.ts`): en snabbstart med fler personer än ägarens tak visas låst.
- Ingen värvningsbelöning via snabbstart: start-routen anropar INTE `recordReferralLink`/`seedHostLikes`.

## Lagring — rå SQL, inga Prisma-modeller
Skäl: en Prisma-kolumn som saknas i databasen fäller ALLA `prisma.group`-frågor. Med rå SQL + `ensurePresetSchema()` är deployen ofarlig i vilken ordning som helst (samma tanke som `lib/referral.ts`).

`prisma/sql/2026-11-29_group_presets.sql` (idempotent) och samma DDL i `ensurePresetSchema()` i `lib/groupPresets.ts` (memoiserad per instans, körs före första läsning/skrivning; fel loggas en gång och funktionerna svarar då "inga snabbstarter"):

```sql
CREATE TABLE IF NOT EXISTS group_presets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id        text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name            text NOT NULL,
  settings        jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  last_started_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_group_presets_owner_name ON group_presets (owner_id, lower(name));
CREATE TABLE IF NOT EXISTS group_preset_members (
  preset_id uuid NOT NULL REFERENCES group_presets(id) ON DELETE CASCADE,
  user_id   text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (preset_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_group_preset_members_user ON group_preset_members (user_id);
ALTER TABLE groups ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS preset_id uuid;
```

`groups.name` / `groups.preset_id` läggs INTE i `schema.prisma` — läs/skriv dem med `$queryRaw`/`$executeRaw`. Kontoradering: allt kaskadraderas. En snabbstart utan medlemmar kvar döljs i listan.

`settings` har formen `GroupSettings` (`lib/groupSettings.ts`); validera med befintliga sanitizers.

## API (kontrakt: `lib/groupPresetTypes.ts` — ändra inte formerna)
Följ mönstret i övriga `app/api/group/*`: `nw_uid`-cookie, 401 utan, `apiMsg()` för feltexter (lägg nya nycklar i båda språkfilerna via UI-agenten: skicka nyckellistan i din slutrapport i stället för att röra `messages/*.json`).

| Route | Gör |
|---|---|
| `GET /api/group/presets` | Mina snabbstarter, senast startad/skapad först. `reachable` per medlem. `locked` = `size > tak` där taket är mitt eget (premium eller ej). |
| `POST /api/group/presets` | Spara. Gäst → 403 `account_required` (gäst = `lib/accountStatus` server-motsvarighet: ingen e-post och ingen apple_sub). `memberIds` ska vara medlemmar i `fromGroupCode` (utom jag själv) eller mina vänner; övriga ignoreras tyst. Tom lista → 400. Samma namn → uppdatera (`updated: true`). Fler än `PRESET_MAX_PER_USER` → 403 `limit`. |
| `PATCH /api/group/presets/[id]` | Namn, medlemmar (samma regel; nya måste vara vänner eller redan med), inställningar. Bara ägaren. |
| `DELETE /api/group/presets/[id]` | Bara ägaren. |
| `POST /api/group/presets/[id]/start` | Se nedan. |
| `GET /api/group/pending?code=` | Väntande inbjudningar i gruppen + `name`, `ownPresetId`, `saved`. Bara medlemmar. |
| `GET /api/group/invite/list` | Utöka: `incoming[].expiresAt`, `incoming[].group` (`InviteGroupInfo`), `outgoing[].expiresAt`. Extra frågor bara när listorna inte är tomma (routen pollas). |
| `GET /api/group/members` | Lägg till `name` (rå SQL i samma eller en billig extra fråga; routen pollas var 5:e s — håll den till EN extra rundresa max, och tålig mot saknad kolumn). |
| `GET /api/group/settings` | Lägg till `name`. |

### Start
1. Äger jag snabbstarten? Annars 404 `not_found`.
2. Har jag en aktiv grupp (`nw_group` + medlemskap)? → 409 `active_group`.
3. Urval = `memberIds ∩ snabbstartens medlemmar` (utelämnat = alla). Ta bort blockerade åt båda håll (se `app/api/friends/block`) och användare som inte finns. Tomt → 400 `empty`.
4. Tak: `1 + urval > mitt tak` → 403 `cap` med `groupFullMessage`.
5. Skapa gruppen (`newGroupCode()` ur `lib/referral.ts`, krockskydd som i `group/create`), kopiera inställningarna till `groups`-kolumnerna, sätt `name` + `preset_id`, lägg mig som medlem.
6. Per inbjuden: upsert pending `GroupInvite` (samma par-logik som `group/invite/route.ts` — unik `(from,to,status)`), `expiresAt = nu + 2 h`. Push: `sendLocalizedPushToUser(to, { key: "groupStart", values: { name: <mitt namn>, group: <snabbstartens namn> }, data: { type: "group_invite", groupCode, fromUserId }, interruptionLevel: "time-sensitive", threadId: "group-invites" })`. `type` är med flit `group_invite`: befintliga app-builds öppnar då /group och reglaget "Gruppinbjudningar" gäller.
7. `last_started_at = now()`, sätt `nw_group`-cookien (samma options som `group/create`), svara `PresetStartResp` (`url` = `inviteUrl(code)`).
8. `rateLimitAllow(…, "preset_start", { limit: 10 })`.

`group/invite/respond` och `link-join` behöver inte ändras (de läser inte TTL:en själva — kontrollera att accept inte nekar en inbjudan som är äldre än 5 min).

## UI (facit: design-HTML:en)
Alla texter i `messages/sv.json` + `messages/en.json` (namnrymd `group.quick.*`, push: `push.groupStart.title` = "{name} startade {group}", `body` = "Häng med och swipa fram kvällens film."). Kör `node scripts/check-i18n-keys.mjs`.

Gemensam hjälpare för inställningschips (klientsäker, t.ex. `lib/groupPresetChips.ts`): tjänster (var för sig) → Film/Serier (utelämnas vid `both`) → gillade genrer (översatta som i GroupSettingsModal) → åldersgräns ("Från 11 år", `0` = "Barntillåten") → "Match: N av M" när tröskeln är satt och storleken är känd. Max 7, sedan "+N". Inget satt → ett chip "Automatiska inställningar".

### 1. Grupp-fliken utan aktiv grupp (`GroupTab.tsx`) — `Main.dc.html`
- Sektionen **Snabbstart** överst när det finns snabbstarter: rubrik + "Ny grupp, samma gäng". Första kortet (senast startat) har cyan ram/bakgrund och fylld cyan Starta-knapp; övriga neutrala med kantlinje-knapp. Avatarstapel (`Avatar`-komponenten, överlapp), namn, "Sara och Jonas" (2 namn, sedan "Sara, Jonas +2"), chips.
- Låst kort (gult): "N personer · kräver Premium", knappen "Lås upp" → webb `/premium`, app `openPremiumUpsell()`.
- **Ny grupp**: två knappar i rad, "Skapa ny grupp" och "Gå med med kod" (den senare öppnar ett litet ark/Modal med kodfältet).
- `InviteLinkPanel` (bjud in med länk) behålls: under "Ny grupp" när det finns snabbstarter, annars överst som idag.
- Tryck på Starta → ark 2.

### 2. Starta igen (nytt ark) — `Starta.dc.html`
- Bottenark (`data-blocking-sheet`, samma arkmönster som `SaveSheet.tsx`/`PickSheet.tsx`), neutral-900, rundning 24.
- Rader med kryssruta per medlem, förbockade. Undertext "Får en notis" eller gult "Har notiser av – du får en länk att skicka" (`reachable`).
- "Lägg till någon": väljare med mina vänner som inte redan är med; valet sparas i snabbstarten (PATCH) och bockas i.
- "Inställningar som följer med" + chips. **Ändra** öppnar redigeringen: namnfält, inställningsformuläret (bryt ut formuläret ur `GroupSettingsModal.tsx` till en återanvändbar komponent som tar `initial`, `memberCount`, `onSave` — gruppens kugghjul ska fungera exakt som förut) och "Ta bort snabbstart" (röd, med bekräftelse).
- Primärknapp (emerald-400, mörk text) "Bjud in N och starta" — N följer kryssrutorna, avstängd vid 0. Under: "Avbryt", "Inbjudan gäller i 2 timmar."
- Lyckad start: stäng arket, `refreshSocial()`, `router.refresh()`, visa vy 3. `active_group`/`cap` → visa serverns text.

### 3. Aktiv grupp (`GroupTab.tsx`) — `Igang.dc.html`
- "Starta gruppswipe" (emerald-400, mörk text, behåll `data-tour="group-start-swipe"`) + raden "Du kan börja direkt. De andra hinner ikapp." när någon inbjudan väntar.
- Kort: gruppens namn (utan namn: "Grupp"), "Gruppkod XXXXXX" (tryck kopierar, som Kopiera gjorde), inställningsknapp för skaparen (`data-tour="group-settings"`), chips från gruppens inställningar.
- "Medlemmar · X av Y är med" (Y = medlemmar + väntande). Medlemsrader som idag — **Anmäl och Ta bort ska finnas kvar** (App Review 1.2), diskret. Den som gått med efter en inbjudan får grön rad "Gick med". Väntande inbjudningar (från `/api/group/pending`, hämtas med socialpollens takt eller var 10:e s medan något väntar) som streckade rader: "Inbjuden · väntar" eller "Inbjuden · har notiser av" + knappen "Skicka länk" (`shareLink` med `https://www.nextwatch.se/g/<KOD>` — lägg en import-fri `lib/inviteUrl.ts`; anropa INTE `/api/group/share`).
- Knapprad: "Bjud in fler" (befintliga inbjudningsmodalen, `data-tour="group-invite"`) och "Lämna".
- "Spara som snabbstart" (cyan kantlinje) när gruppen har ≥ 2 medlemmar och `saved` är false → ark 5.
- `CommonWatchlistSection`, rapportmodal och coach marks behålls.
- `GroupBar.tsx`: visa namnet i stället för koden när gruppen har ett.

### 4. Inbjudan (`IncomingInvites.tsx`) — `Mottagare.dc.html`
Stort kort per inbjudan: avsändarens avatar, "{namn} bjuder in till" + gruppnamnet (utan namn: "en grupp"), "Du och Jonas är inbjudna" (från `group.others`), chips, **Gå med** (vit) / **Inte ikväll**, "Gäller i 1 h 58 min" (räknas från `expiresAt`, uppdateras varje minut; saknas `expiresAt` visas inget). Notisbubblan överst på skärmen i designen är OS-notisen, inte UI.

### 5. Spara gänget (nytt ark) — `Spara.dc.html`
- Öppnas av knappen i vy 3, och automatiskt EN gång per grupp (localStorage `nw_qs_prompt_<kod>`) när matchöverlägget stängs (`OverlayMount.tsx` → `dismiss`), om gruppen har ≥ 2 medlemmar, `saved` är false och användaren har konto.
- Namnfält (förifyllt med gruppens namn om det finns, max 30 tecken), kryssrutor för övriga medlemmar, chips, "Spara som snabbstart" (cyan), "Inte nu".
- Gäst som trycker på knappen i vy 3: `nudgeSignup("group")`; svarar servern `account_required` → notis "Skapa ett konto för att spara gänget".

### Mätning
`funnel()`-event: `qs_save_prompt`, `qs_saved`, `qs_start_sheet`, `qs_started` (`{ invited, unreachable }`), `qs_link_sent`, `qs_invite_joined` (mottagaren trycker Gå med på en namngiven inbjudan). Lägg en grupp "Snabbstart" i `lib/funnelSteps.ts`.

## Regler för bygget
- Rör inte iOS-/Android-specifika grenar. Ingen native-ändring behövs (allt är webb).
- Behåll befintligt beteende för grupper utan namn och för manuella inbjudningar.
- Tillgänglighet: riktiga `<button>`/`<label>`/`<input>`, tryckytor ≥ 44 px.
- Kör `npx tsc --noEmit`, `npm run lint` och `node scripts/check-i18n-keys.mjs` innan du rapporterar klart. Committa och pusha INTE — arkitekten granskar och driftsätter.
