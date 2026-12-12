/**
 * Slår upp samma svenska strängar som appen visar (messages/sv.json), så att
 * testerna följer med när copyn ändras i stället för att hårdkoda text.
 */
import sv from "../messages/sv.json";

type Tree = { [k: string]: string | Tree };

export function t(key: string, vars: Record<string, string | number> = {}): string {
  let node: string | Tree = sv as unknown as Tree;
  for (const part of key.split(".")) {
    if (typeof node === "string" || !(part in node)) throw new Error(`[e2e] Saknad översättning: ${key}`);
    node = node[part];
  }
  if (typeof node !== "string") throw new Error(`[e2e] ${key} är inte en sträng`);
  return node.replace(/\{(\w+)\}/g, (_, k: string) => (k in vars ? String(vars[k]) : `{${k}}`));
}

/** Exakt matchning (trimmad) för text som kan innehålla regex-tecken. */
export function exact(text: string): RegExp {
  return new RegExp(`^\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);
}

/** Matchning från början av namnet — t.ex. "Filter" även när en räknare står efter. */
export function startsWith(text: string): RegExp {
  return new RegExp(`^\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
}

/** Namnet innehåller texten (var som helst). */
export function contains(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
}
