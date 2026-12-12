-- 2026-12-12: "aldrig" kontra "inte nu" för nej (lib/dislikeMemory.ts).
-- Nullbar med flit: NULL på en befintlig dislike-rad räknas som 1 nej, så ingen
-- backfill behövs. ensureDislikeCountColumn() kör samma DDL idempotent vid
-- första anropet; filen finns för dokumentation/manuell körning.
-- Ingen Prisma-kolumn (lägg den INTE i schema.prisma): rå SQL överallt.
ALTER TABLE ratings ADD COLUMN IF NOT EXISTS dislike_count integer;
