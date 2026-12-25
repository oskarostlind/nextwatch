// lib/discoverServices.ts
//
// Tjänstefiltret i Discover: appens tjänstnycklar (lib/providers.ts) → TMDB:s
// provider-id:n. Id:na slås upp i TMDB:s egen katalog för regionen, så alla
// varianter av samma tjänst (t.ex. "Netflix Standard with Ads") kommer med och
// ett bytt id inte tömmer listan tyst. FALLBACK gäller när katalogen inte svarar
// eller saknar namnet.

import { PROVIDERS, type ProviderKey } from "@/lib/providers";
import { normService } from "@/lib/serviceMatch";
import { tmdbGet } from "@/lib/tmdbPeople";

const FALLBACK: Record<ProviderKey, number[]> = {
  netflix: [8, 1796],
  "disney-plus": [337],
  "prime-video": [119, 9, 2100],
  max: [1899, 384],
  viaplay: [76],
  "apple-tv-plus": [350],
  skyshowtime: [1773],
  "svt-play": [383],
  "tv4-play": [113],
};

/** Andra namn TMDB använder för samma tjänst (normaliserade). */
const ALIASES: Partial<Record<ProviderKey, string[]>> = {
  "apple-tv-plus": ["appletv"],
  "svt-play": ["svt"],
  "tv4-play": ["tv4"],
};

/** SVT Play och TV4 Play är gratis/reklamfinansierade — bara "flatrate" hade gett tomt. */
export const SERVICE_MONETIZATION = ["flatrate", "free", "ads"] as const;

export function parseServices(raw: string | null): ProviderKey[] {
  const wanted = new Set((raw ?? "").split(","));
  return PROVIDERS.filter((p) => wanted.has(p.key)).map((p) => p.key);
}

export async function serviceProviderIds(
  services: ProviderKey[],
  type: "movie" | "tv",
  region: string
): Promise<Set<number>> {
  const catalog = await tmdbGet<{ results?: { provider_id: number; provider_name: string }[] }>(
    `/watch/providers/${type}?watch_region=${encodeURIComponent(region)}`,
    86400
  )
    .then((d) => (d.results ?? []).map((p) => ({ id: p.provider_id, name: normService(p.provider_name) })))
    .catch(() => []);

  const ids = new Set<number>();
  for (const key of services) {
    const label = PROVIDERS.find((p) => p.key === key)!.label;
    const names = [normService(label), ...(ALIASES[key] ?? [])];
    const hits = catalog.filter((p) => names.includes(p.name));
    for (const id of hits.length ? hits.map((p) => p.id) : FALLBACK[key]) ids.add(id);
  }
  return ids;
}

type RegionOffers = Partial<Record<(typeof SERVICE_MONETIZATION)[number], { provider_id: number }[]>>;

/** Finns titeln på någon av tjänsterna i regionen? Används där TMDB inte kan filtrera åt oss. */
export async function isOnServices(
  type: "movie" | "tv",
  id: number,
  region: string,
  providerIds: ReadonlySet<number>
): Promise<boolean> {
  const d = await tmdbGet<{ results?: Record<string, RegionOffers> }>(`/${type}/${id}/watch/providers`, 86400);
  const offers = d.results?.[region];
  return SERVICE_MONETIZATION.some((m) => (offers?.[m] ?? []).some((p) => providerIds.has(p.provider_id)));
}
