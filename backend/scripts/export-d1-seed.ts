import fs from "fs";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const ADMIN_EMAIL =
  process.env.ADMIN_SEED_EMAIL?.trim().toLowerCase() || "mselvaganapathi257@gmail.com";

function esc(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "number") return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}

async function main() {
  const lines: string[] = [];

  const cs = await prisma.collegeSettings.findUnique({ where: { id: "default" } });
  if (cs) {
    lines.push(
      `INSERT OR IGNORE INTO CollegeSettings (id, name, shortName, tagline, emailDomain, batchYears, extraDepartments, updatedAt) VALUES (${esc(cs.id)}, ${esc(cs.name)}, ${esc(cs.shortName)}, ${esc(cs.tagline)}, ${esc(cs.emailDomain)}, ${esc(cs.batchYears)}, ${esc(cs.extraDepartments)}, CURRENT_TIMESTAMP);`
    );
  }

  for (const perm of await prisma.permission.findMany()) {
    lines.push(
      `INSERT OR IGNORE INTO Permission (id, code, module, description) VALUES (${esc(perm.id)}, ${esc(perm.code)}, ${esc(perm.module)}, ${esc(perm.description)});`
    );
  }

  for (const rp of await prisma.rolePermission.findMany()) {
    lines.push(
      `INSERT OR IGNORE INTO RolePermission (id, role, permissionId) VALUES (${esc(rp.id)}, ${esc(rp.role)}, ${esc(rp.permissionId)});`
    );
  }

  for (const sc of await prisma.skillCategory.findMany()) {
    lines.push(
      `INSERT OR IGNORE INTO SkillCategory (id, label, description, weightPct, sortOrder, status) VALUES (${esc(sc.id)}, ${esc(sc.label)}, ${esc(sc.description)}, ${esc(sc.weightPct)}, ${esc(sc.sortOrder)}, ${esc(sc.status)});`
    );
  }

  const admin = await prisma.user.findUnique({ where: { email: ADMIN_EMAIL } });
  if (admin) {
    lines.push(
      `INSERT OR IGNORE INTO User (id, email, passwordHash, mustChangePassword, failedLoginCount, tokenVersion, name, role, isActive, totpEnabled, createdAt) VALUES (${esc(admin.id)}, ${esc(admin.email)}, ${esc(admin.passwordHash)}, 0, 0, 0, ${esc(admin.name)}, ${esc(admin.role)}, 1, 0, CURRENT_TIMESTAMP);`
    );
  }

  fs.writeFileSync("migrations/0002_admin_seed.sql", lines.join("\n") + "\n", "utf8");
  console.log(`Wrote migrations/0002_admin_seed.sql (${lines.length} statements)`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
