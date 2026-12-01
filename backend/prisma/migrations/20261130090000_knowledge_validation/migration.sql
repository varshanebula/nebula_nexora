-- AlterEnum
ALTER TYPE "TaskGate" ADD VALUE 'KNOWLEDGE_CAPTURED';

-- AlterTable
ALTER TABLE "KnowledgeItem" ADD COLUMN     "reviewNote" TEXT,
ADD COLUMN     "verifiedById" TEXT;

-- AddForeignKey
ALTER TABLE "KnowledgeItem" ADD CONSTRAINT "KnowledgeItem_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

