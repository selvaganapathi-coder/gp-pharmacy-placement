-- Proctoring & anti-cheating telemetry columns on TestAttempt
ALTER TABLE "TestAttempt" ADD COLUMN "startIp" TEXT;
ALTER TABLE "TestAttempt" ADD COLUMN "lastIp" TEXT;
ALTER TABLE "TestAttempt" ADD COLUMN "userAgent" TEXT;
ALTER TABLE "TestAttempt" ADD COLUMN "ipChangeCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "TestAttempt" ADD COLUMN "copyAttemptCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "TestAttempt" ADD COLUMN "windowBlurCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "TestAttempt" ADD COLUMN "proctorEvents" TEXT;
