-- Persist arena name and courts collected at owner registration so the
-- first sign-in can pre-fill setup even on a different browser.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "ownerArenaName" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "ownerCourts" JSONB;
