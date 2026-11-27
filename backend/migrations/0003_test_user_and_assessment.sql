-- Test Student & Staff accounts (password: Test@1234)
INSERT OR IGNORE INTO "User" (
  "id", "email", "passwordHash", "mustChangePassword", "failedLoginCount", "tokenVersion",
  "name", "role", "program", "levelType", "level", "section", "rollNo", "isActive", "totpEnabled", "createdAt"
) VALUES (
  'test-student-001',
  'student.test@gppharmacy.edu',
  '$2b$10$mJP8xoXg5yzZ0oQPAVKNm.RPmfYFb4vEie7xSNMEn/T5xMHFn5aLW',
  0, 0, 0,
  'Test Student', 'STUDENT', 'BPHARM', 'YEAR', 1, 'A', '01', 1, 0, CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO "User" (
  "id", "email", "passwordHash", "mustChangePassword", "failedLoginCount", "tokenVersion",
  "name", "role", "program", "levelType", "level", "section", "rollNo", "isActive", "totpEnabled", "createdAt"
) VALUES (
  'test-staff-001',
  'staff.test@gppharmacy.edu',
  '$2b$10$mJP8xoXg5yzZ0oQPAVKNm.RPmfYFb4vEie7xSNMEn/T5xMHFn5aLW',
  0, 0, 0,
  'Test Staff', 'STAFF', 'BPHARM', 'YEAR', 1, 'A', NULL, 1, 0, CURRENT_TIMESTAMP
);

-- Published Sample Assessment
INSERT OR IGNORE INTO "Test" (
  "id", "title", "description", "durationMin", "passPercentage", "negativeMarking",
  "maxAttempts", "totalMarks", "isPublished", "resultsPublished", "allowRetake",
  "program", "levelType", "level", "section", "assessmentType", "maxScore", "createdById", "createdAt"
) VALUES (
  'test-assessment-001',
  'Sample Pharmacy Aptitude Test',
  'Sample published assessment for testing student and admin workflows.',
  15, 40, 0, 1, 5, 1, 0, 0,
  'BPHARM', 'YEAR', 1, 'A', 'APTITUDE', 5,
  (SELECT "id" FROM "User" WHERE "email" = 'mselvaganapathi257@gmail.com' LIMIT 1),
  CURRENT_TIMESTAMP
);

-- 5 Sample Questions + Options
INSERT OR IGNORE INTO "Question" ("id", "testId", "prompt", "questionType", "difficulty", "marks", "order") VALUES
  ('test-q-001', 'test-assessment-001', 'Which route of drug administration provides 100% bioavailability?', 'SINGLE_MCQ', 'EASY', 1, 1),
  ('test-q-002', 'test-assessment-001', 'What is the normal adult resting heart rate range (beats per minute)?', 'SINGLE_MCQ', 'EASY', 1, 2),
  ('test-q-003', 'test-assessment-001', 'If a tablet contains 250 mg of active drug, how many grams are in 8 tablets?', 'SINGLE_MCQ', 'MEDIUM', 1, 3),
  ('test-q-004', 'test-assessment-001', 'Which vitamin deficiency causes scurvy?', 'SINGLE_MCQ', 'EASY', 1, 4),
  ('test-q-005', 'test-assessment-001', 'A solution has 5 g of solute in 250 mL. What is its % w/v concentration?', 'SINGLE_MCQ', 'MEDIUM', 1, 5);

INSERT OR IGNORE INTO "Option" ("id", "questionId", "text", "isCorrect") VALUES
  ('test-o-001a', 'test-q-001', 'Oral', 0),
  ('test-o-001b', 'test-q-001', 'Intravenous (IV)', 1),
  ('test-o-001c', 'test-q-001', 'Subcutaneous', 0),
  ('test-o-001d', 'test-q-001', 'Rectal', 0),

  ('test-o-002a', 'test-q-002', '30–50 bpm', 0),
  ('test-o-002b', 'test-q-002', '60–100 bpm', 1),
  ('test-o-002c', 'test-q-002', '110–140 bpm', 0),
  ('test-o-002d', 'test-q-002', '150–180 bpm', 0),

  ('test-o-003a', 'test-q-003', '1 g', 0),
  ('test-o-003b', 'test-q-003', '2 g', 1),
  ('test-o-003c', 'test-q-003', '4 g', 0),
  ('test-o-003d', 'test-q-003', '0.5 g', 0),

  ('test-o-004a', 'test-q-004', 'Vitamin A', 0),
  ('test-o-004b', 'test-q-004', 'Vitamin C', 1),
  ('test-o-004c', 'test-q-004', 'Vitamin D', 0),
  ('test-o-004d', 'test-q-004', 'Vitamin B12', 0),

  ('test-o-005a', 'test-q-005', '1% w/v', 0),
  ('test-o-005b', 'test-q-005', '2% w/v', 1),
  ('test-o-005c', 'test-q-005', '5% w/v', 0),
  ('test-o-005d', 'test-q-005', '0.5% w/v', 0);
