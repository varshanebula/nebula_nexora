-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "dedupeKey" TEXT;

-- AlterTable
ALTER TABLE "TransitionCase" ADD COLUMN     "firstDayPlan" JSONB,
ADD COLUMN     "mentorId" TEXT;

-- CreateTable
CREATE TABLE "CaseRequirement" (
    "id" TEXT NOT NULL,
    "transitionCaseId" TEXT NOT NULL,
    "kind" "RequirementKind" NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "CaseRequirement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CaseRequirement_transitionCaseId_kind_name_key" ON "CaseRequirement"("transitionCaseId", "kind", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");

-- AddForeignKey
ALTER TABLE "TransitionCase" ADD CONSTRAINT "TransitionCase_mentorId_fkey" FOREIGN KEY ("mentorId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaseRequirement" ADD CONSTRAINT "CaseRequirement_transitionCaseId_fkey" FOREIGN KEY ("transitionCaseId") REFERENCES "TransitionCase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

