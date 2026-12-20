-- Per-student, per-exam retake permission
ALTER TABLE "TestAttempt" ADD COLUMN "retakeAllowed" INTEGER NOT NULL DEFAULT 0;
