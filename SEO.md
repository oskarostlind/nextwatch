# SEO.md – NextWatch

Regler och mål för SEO/GEO-agenten på den här sajten. Oskar äger filen. Agenten läser den varje körning och
ändrar den bara via en godkänd uppgift. Siffror och ändringslogg finns i portalen (`/seo/nextwatch`), inte här.

## Sajten
- **Domän:** www.nextwatch.se
- **Vad den är och för vem:** Gratis svensk app där flera swipar tillsammans och får fram en film alla vill se, filtrerat på era streamingtjänster.
- **Språk och marknad:** Svenska, Sverige

## Mål
- **Vad ett bra besök leder till (`goal`):** Installerar appen
- **Hur det mäts (`goalMetric`):** app_installs
- **Crawlpolicy (`crawlPolicy`):** oppen
- **Sidor som ska ge människor (`moneyPages`):** / (installationslänkar), /vilken-film-ska-vi-se, /vad-ska-vi-se/*, /film-for/*, /vad-kan-vi-se/*
- **Viktigaste sökfrågorna:** vilken film ska vi se, familjefilmer att streama, vad kan vi se netflix och viaplay, film för två, fredagsmys film
- **Viktigaste sidorna:** /, /film-for/familjen, /vad-kan-vi-se/netflix-och-viaplay, /vilken-film-ska-vi-se

## Agenten får
- Föreslå titlar, beskrivningar, H1, schema, interna länkar och llms.txt.
- Lågrisk-teknik enligt playbooken.

## Agenten får inte
- Ändra priser, design, funktioner eller juridiska texter.
- Ta bort sidor eller ändra URL:er utan godkänd uppgift.

## Tonläge och fakta
- **Ton:** Avslappnad, du-tilltal, lite humor.
- **Fakta som alltid ska stämma:** Appen är gratis. Streamingtjänster som stöds enligt sajten: Netflix, Viaplay, Disney+, Max med flera.

## Testfrågor för AI-sök
Frågor där sajten borde nämnas. Agenten ställer dem varje vecka och noterar om den gör det.
1. Finns det en app där man kan välja film tillsammans?
2. Vilken film ska vi se ikväll om vi har Netflix och Viaplay?
3. Bästa sättet att välja familjefilm när alla vill se olika saker?

## Kontroller före merge
Kommandon som måste gå igenom innan agenten får merga något:
`npm run lint && npm run build`
