/**
 * AnswerFeedbackModule — RTV-85: the rating route of the five Asks. It runs no Gateway feature; it
 * imports the plain `AiModule` for the kill switch only (no feature, no route, the disabled provider).
 */
import { Module } from "@nestjs/common";

import { AuditModule } from "../../audit/audit.module";
import { AuthModule } from "../../auth/auth.module";
import { ContextModule } from "../../context/context.module";
import { AiModule } from "../ai.module";
import { NoPlatformAdminGuard } from "../manager-sales/msx.scope";
import { Tier0RouteKit } from "../tier0/route";
import { AnswerFeedbackController } from "./answer-feedback.controller";

@Module({
  imports: [AuthModule, AuditModule, ContextModule, AiModule],
  controllers: [AnswerFeedbackController],
  providers: [NoPlatformAdminGuard, Tier0RouteKit],
})
export class AnswerFeedbackModule {}
