ALTER TABLE "User" ADD COLUMN "profileCompletedAt" TIMESTAMP(3);

-- Accounts registered before separate profile completion have already signed up.
-- Preserve their signup reward eligibility even if they later clear their phone.
UPDATE "User" SET "profileCompletedAt" = "createdAt";
