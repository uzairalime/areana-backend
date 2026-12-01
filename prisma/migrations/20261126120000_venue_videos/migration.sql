-- Venue clips. Empty for every existing arena. Photos stay on `images`.
ALTER TABLE "Venue" ADD COLUMN "videos" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
