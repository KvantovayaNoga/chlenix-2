-- Подтверждение e-mail + двухфакторная аутентификация по e-mail.
-- Идемпотентно (повторное применение безопасно).

-- users.email_verified_at / users.two_factor_enabled
DO $$ BEGIN
  ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email_verified_at" TIMESTAMP(3);
EXCEPTION WHEN duplicate_column THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "two_factor_enabled" BOOLEAN NOT NULL DEFAULT false;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;

-- enum для назначения одноразовых токенов
DO $$ BEGIN
  CREATE TYPE "VerificationPurpose" AS ENUM ('email_verify', 'two_factor');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- verification_tokens: ссылки подтверждения e-mail и коды 2FA
CREATE TABLE IF NOT EXISTS "verification_tokens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "purpose" "VerificationPurpose" NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_tokens_pkey" PRIMARY KEY ("id")
);

DO $$ BEGIN
  ALTER TABLE "verification_tokens"
    ADD CONSTRAINT "verification_tokens_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "verification_tokens_user_id_purpose_idx" ON "verification_tokens"("user_id", "purpose");
CREATE INDEX IF NOT EXISTS "verification_tokens_token_hash_idx" ON "verification_tokens"("token_hash");

-- 2026-12-21: подтверждение СМЕНЫ адреса e-mail (третий purpose)
DO $$ BEGIN
  ALTER TYPE "VerificationPurpose" ADD VALUE IF NOT EXISTS 'confirm_email';
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
