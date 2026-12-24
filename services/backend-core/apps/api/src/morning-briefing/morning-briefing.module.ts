/**
 * RTV-83 — the Console's own morning summary email choice. Imports as `ConsoleSalesModule` does.
 */
import { Module } from "@nestjs/common";

import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { ContextModule } from "../context/context.module";
import { MorningBriefingController } from "./morning-briefing.controller";
import { MorningBriefingService } from "./morning-briefing.service";

@Module({
  imports: [AuthModule, AuditModule, ContextModule],
  controllers: [MorningBriefingController],
  providers: [MorningBriefingService],
})
export class MorningBriefingModule {}
