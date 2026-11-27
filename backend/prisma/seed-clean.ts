import { PrismaClient, Role } from "@prisma/client";
import { ensurePermissionCatalog } from "../server/permissions";
import {
  DEFAULT_SEED_PASSWORD,
  hashPassword,
  seedForcePasswordChange,
} from "../server/password";
import { ensureSkillCategories } from "../server/skillsService";

const prisma = new PrismaClient();

const EMAIL_DOMAIN = process.env.COLLEGE_EMAIL_DOMAIN?.trim() || "gppharmacy.edu";
const ADMIN_EMAIL = process.env.ADMIN_SEED_EMAIL?.trim().toLowerCase() || `admin@${EMAIL_DOMAIN}`;

async function main() {
  // Remove all demo/test data in foreign-key-safe order.
  await prisma.studentAnswer.deleteMany({});
  await prisma.testAttempt.deleteMany({});
  await prisma.option.deleteMany({});
  await prisma.question.deleteMany({});
  await prisma.test.deleteMany({});

  await prisma.bankOption.deleteMany({});
  await prisma.bankQuestion.deleteMany({});
  await prisma.questionBank.deleteMany({});
  await prisma.questionCategory.deleteMany({});

  await prisma.studentSkillScore.deleteMany({});
  await prisma.skillSemester.deleteMany({});
  await prisma.skillProgram.deleteMany({});
  await prisma.skill.deleteMany({});

  await prisma.staffAssignment.deleteMany({});
  await prisma.staffBranchScope.deleteMany({});
  await prisma.session.deleteMany({});
  await prisma.campusAnnouncement.deleteMany({});
  await prisma.auditLog.deleteMany({});
  await prisma.user.deleteMany({});

  await prisma.collegeSettings.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      name: "G.P. Pharmacy College",
      shortName: "GP Pharmacy",
      tagline: "The Future of Pharmacy",
      emailDomain: EMAIL_DOMAIN,
    },
    update: {
      emailDomain: EMAIL_DOMAIN,
    },
  });

  await ensurePermissionCatalog();
  await ensureSkillCategories();

  const rawPassword = process.env.ADMIN_SEED_PASSWORD?.trim() || DEFAULT_SEED_PASSWORD;
  const passwordHash = await hashPassword(rawPassword);

  const admin = await prisma.user.create({
    data: {
      email: ADMIN_EMAIL,
      name: "Administrator",
      role: Role.ADMIN,
      passwordHash,
      mustChangePassword: process.env.ADMIN_SEED_PASSWORD ? false : seedForcePasswordChange(),
      isActive: true,
    },
    select: { id: true, email: true, role: true },
  });

  console.log("Clean database initialized (demo/test data removed).");
  console.log(`Admin account ready: ${admin.email}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
