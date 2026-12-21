-- DropForeignKey
ALTER TABLE "SpoolerEvent" DROP CONSTRAINT "SpoolerEvent_agentId_windowsJobId_submittedAt_fkey";

-- DropForeignKey
ALTER TABLE "SpoolerJob" DROP CONSTRAINT "SpoolerJob_agentId_fkey";

-- DropForeignKey
ALTER TABLE "WindowsAgent" DROP CONSTRAINT "WindowsAgent_queueId_fkey";

-- AddForeignKey
ALTER TABLE "WindowsAgent" ADD CONSTRAINT "WindowsAgent_queueId_fkey" FOREIGN KEY ("queueId") REFERENCES "PrinterQueue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpoolerJob" ADD CONSTRAINT "SpoolerJob_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "WindowsAgent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpoolerEvent" ADD CONSTRAINT "SpoolerEvent_agentId_windowsJobId_submittedAt_fkey" FOREIGN KEY ("agentId", "windowsJobId", "submittedAt") REFERENCES "SpoolerJob"("agentId", "windowsJobId", "submittedAt") ON DELETE RESTRICT ON UPDATE CASCADE;
