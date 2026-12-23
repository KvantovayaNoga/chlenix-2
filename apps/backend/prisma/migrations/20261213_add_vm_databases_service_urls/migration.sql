-- СУБД на ВМ + чекбокс «Наличие URL» у сервисов.
-- Идемпотентно (повторное применение безопасно).

-- ============================================================
-- vm_databases: сущность «СУБД» по аналогии с services
-- ============================================================
CREATE TABLE IF NOT EXISTS "vm_databases" (
    "id" TEXT NOT NULL,
    "virtual_machine_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" TEXT,
    "port" TEXT,
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" TEXT,

    CONSTRAINT "vm_databases_pkey" PRIMARY KEY ("id")
);

DO $$ BEGIN
    ALTER TABLE "vm_databases" ADD CONSTRAINT "vm_databases_virtual_machine_id_fkey"
        FOREIGN KEY ("virtual_machine_id") REFERENCES "virtual_machines"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "vm_databases" ADD CONSTRAINT "vm_databases_updated_by_fkey"
        FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "vm_databases_virtual_machine_id_idx" ON "vm_databases"("virtual_machine_id");

-- ============================================================
-- services.urls: JSON-массив [{url, description}] (чекбокс «Наличие URL»)
-- ============================================================
DO $$ BEGIN
    ALTER TABLE "services" ADD COLUMN "urls" JSONB;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
