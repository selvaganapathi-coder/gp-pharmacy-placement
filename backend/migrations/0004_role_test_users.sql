UPDATE "User" SET "passwordHash" = '$2b$10$QkwD8FnlCoQROyoPn8MSIulhtdSXQ/PMmtao09/xDZaDsX/7Uqzeu'
WHERE "email" IN ('student.test@gppharmacy.edu', 'staff.test@gppharmacy.edu');

INSERT OR IGNORE INTO "User" (
  "id", "email", "passwordHash", "mustChangePassword", "failedLoginCount", "tokenVersion",
  "name", "role", "program", "levelType", "level", "section", "rollNo", "isActive", "totpEnabled", "createdAt"
) VALUES (
  'test-faculty-001',
  'faculty.test@gppharmacy.edu',
  '$2b$10$QkwD8FnlCoQROyoPn8MSIulhtdSXQ/PMmtao09/xDZaDsX/7Uqzeu',
  0, 0, 0,
  'Test Faculty', 'FACULTY', 'BPHARM', 'YEAR', 1, 'A', NULL, 1, 0, CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO "User" (
  "id", "email", "passwordHash", "mustChangePassword", "failedLoginCount", "tokenVersion",
  "name", "role", "program", "levelType", "level", "section", "rollNo", "isActive", "totpEnabled", "createdAt"
) VALUES (
  'test-admin-001',
  'admin.test@gppharmacy.edu',
  '$2b$10$QkwD8FnlCoQROyoPn8MSIulhtdSXQ/PMmtao09/xDZaDsX/7Uqzeu',
  0, 0, 0,
  'Test Admin', 'ADMIN', NULL, NULL, NULL, NULL, NULL, 1, 0, CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO "User" (
  "id", "email", "passwordHash", "mustChangePassword", "failedLoginCount", "tokenVersion",
  "name", "role", "program", "levelType", "level", "section", "rollNo", "isActive", "totpEnabled", "createdAt"
) VALUES (
  'test-superadmin-001',
  'superadmin.test@gppharmacy.edu',
  '$2b$10$QkwD8FnlCoQROyoPn8MSIulhtdSXQ/PMmtao09/xDZaDsX/7Uqzeu',
  0, 0, 0,
  'Test Super Admin', 'SUPER_ADMIN', NULL, NULL, NULL, NULL, NULL, 1, 0, CURRENT_TIMESTAMP
);
