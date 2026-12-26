-- Keep the player's cancel reason on the booking so the arena and
-- the player can both see why an upcoming slot was released.
ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "cancelReason" TEXT;
