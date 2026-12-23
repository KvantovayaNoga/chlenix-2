-- Настройки приложения (правка «на лету» через админ-панель: SMTP и др.).
-- Идемпотентно (повторное применение безопасно).

CREATE TABLE IF NOT EXISTS "app_settings" (
    "key" TEXT NOT NULL,
    "value" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" TEXT,

    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("key")
);

-- Новый тип действия аудита для изменения настроек
DO $$ BEGIN
  ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'settings';
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
