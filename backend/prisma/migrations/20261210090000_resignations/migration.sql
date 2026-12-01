-- CreateEnum
CREATE TYPE "ResignationStatus" AS ENUM ('SUBMITTED', 'ACCEPTED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "Resignation" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "proposedLastDay" DATE NOT NULL,
    "reasonEncrypted" TEXT NOT NULL,
    "status" "ResignationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "agreedLastDay" DATE,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "transitionCaseId" TEXT,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Resignation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Resignation_organizationId_status_idx" ON "Resignation"("organizationId", "status");

-- CreateIndex
CREATE INDEX "Resignation_employeeId_idx" ON "Resignation"("employeeId");

-- AddForeignKey
ALTER TABLE "Resignation" ADD CONSTRAINT "Resignation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Resignation" ADD CONSTRAINT "Resignation_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

