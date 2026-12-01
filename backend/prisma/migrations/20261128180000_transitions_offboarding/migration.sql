-- CreateEnum
CREATE TYPE "TaskGate" AS ENUM ('NONE', 'RESPONSIBILITY_PLAN', 'HANDOVER_VALIDATION', 'ACCESS_REVIEW', 'ACCESS_CHANGES', 'ASSET_RETURN');

-- CreateEnum
CREATE TYPE "TransferPlan" AS ENUM ('UNDECIDED', 'TRANSFER', 'SPLIT', 'TEAM', 'UNASSIGNED');

-- CreateEnum
CREATE TYPE "AccessStatus" AS ENUM ('ACTIVE', 'PENDING_GRANT', 'REVOKED', 'DENIED');

-- CreateEnum
CREATE TYPE "AccessDecision" AS ENUM ('GRANT', 'DENY', 'REVOKE', 'RETAIN');

-- CreateEnum
CREATE TYPE "AssetStatus" AS ENUM ('ASSIGNED', 'RETURNED', 'WRITTEN_OFF');

-- AlterTable
ALTER TABLE "Responsibility" ADD COLUMN     "handedOverAt" TIMESTAMP(3),
ADD COLUMN     "teamDepartmentId" TEXT,
ADD COLUMN     "transferPlan" "TransferPlan" NOT NULL DEFAULT 'UNDECIDED',
ADD COLUMN     "validatedAt" TIMESTAMP(3),
ADD COLUMN     "validatedById" TEXT;

-- AlterTable
ALTER TABLE "WorkflowTask" ADD COLUMN     "gate" "TaskGate" NOT NULL DEFAULT 'NONE';

-- AlterTable
ALTER TABLE "WorkflowTemplateTask" ADD COLUMN     "gate" "TaskGate" NOT NULL DEFAULT 'NONE';

-- CreateTable
CREATE TABLE "DepartmentRequirement" (
    "id" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "kind" "RequirementKind" NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "DepartmentRequirement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResponsibilitySuccessor" (
    "responsibilityId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,

    CONSTRAINT "ResponsibilitySuccessor_pkey" PRIMARY KEY ("responsibilityId","employeeId")
);

-- CreateTable
CREATE TABLE "AccessGrant" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "system" TEXT NOT NULL,
    "level" TEXT,
    "status" "AccessStatus" NOT NULL DEFAULT 'ACTIVE',
    "transitionCaseId" TEXT,
    "decision" "AccessDecision",
    "decisionNote" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "confirmedById" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccessGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "assetTag" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "employeeId" TEXT,
    "status" "AssetStatus" NOT NULL DEFAULT 'ASSIGNED',
    "returnNote" TEXT,
    "returnedAt" TIMESTAMP(3),
    "verifiedById" TEXT,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DepartmentRequirement_departmentId_kind_name_key" ON "DepartmentRequirement"("departmentId", "kind", "name");

-- CreateIndex
CREATE INDEX "AccessGrant_employeeId_status_idx" ON "AccessGrant"("employeeId", "status");

-- CreateIndex
CREATE INDEX "AccessGrant_transitionCaseId_idx" ON "AccessGrant"("transitionCaseId");

-- CreateIndex
CREATE INDEX "Asset_employeeId_status_idx" ON "Asset"("employeeId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Asset_organizationId_assetTag_key" ON "Asset"("organizationId", "assetTag");

-- AddForeignKey
ALTER TABLE "DepartmentRequirement" ADD CONSTRAINT "DepartmentRequirement_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Responsibility" ADD CONSTRAINT "Responsibility_teamDepartmentId_fkey" FOREIGN KEY ("teamDepartmentId") REFERENCES "Department"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Responsibility" ADD CONSTRAINT "Responsibility_validatedById_fkey" FOREIGN KEY ("validatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResponsibilitySuccessor" ADD CONSTRAINT "ResponsibilitySuccessor_responsibilityId_fkey" FOREIGN KEY ("responsibilityId") REFERENCES "Responsibility"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResponsibilitySuccessor" ADD CONSTRAINT "ResponsibilitySuccessor_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessGrant" ADD CONSTRAINT "AccessGrant_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessGrant" ADD CONSTRAINT "AccessGrant_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessGrant" ADD CONSTRAINT "AccessGrant_transitionCaseId_fkey" FOREIGN KEY ("transitionCaseId") REFERENCES "TransitionCase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessGrant" ADD CONSTRAINT "AccessGrant_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessGrant" ADD CONSTRAINT "AccessGrant_confirmedById_fkey" FOREIGN KEY ("confirmedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

