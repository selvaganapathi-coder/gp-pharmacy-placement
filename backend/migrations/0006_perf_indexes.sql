-- Performance indexes to eliminate full table scans in D1
CREATE INDEX IF NOT EXISTS "Option_questionId_idx" ON "Option"("questionId");
CREATE INDEX IF NOT EXISTS "BankOption_questionId_idx" ON "BankOption"("questionId");
CREATE INDEX IF NOT EXISTS "Question_testId_order_idx" ON "Question"("testId", "order");
CREATE INDEX IF NOT EXISTS "TestAttempt_testId_attemptNumber_idx" ON "TestAttempt"("testId", "attemptNumber");
CREATE INDEX IF NOT EXISTS "StudentAnswer_attemptId_idx" ON "StudentAnswer"("attemptId");
CREATE INDEX IF NOT EXISTS "Test_isPublished_createdAt_idx" ON "Test"("isPublished", "createdAt");
