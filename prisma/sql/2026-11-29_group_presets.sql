-- Snabbstart (sparade gäng, "Skapa igen") 2026-11-29 — se docs/snabbstart.md.
-- Additiv och idempotent. Läses/skrivs med rå SQL i lib/groupPresets.ts (ingen
-- Prisma-modell, och groups.name / groups.preset_id står INTE i schema.prisma:
-- en Prisma-kolumn som saknas i databasen fäller alla prisma.group-frågor).
-- Samma DDL körs av ensurePresetSchema() vid första anropet, så deployen är
-- ofarlig i vilken ordning som helst — den här filen är för den som vill köra
-- den för hand i förväg.
--
-- Allt kaskadraderas från users, så kontoradering behöver inget extra.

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
