/** PricingHealthModule — RTV-20: the Console runtime of `pricing/pricing-health.yaml`. */
import { Module } from "@nestjs/common";

import { AuthModule } from "../../auth/auth.module";
import { ContextModule } from "../../context/context.module";
import { PricingHealthController } from "./health.controller";
import { PricingHealthService } from "./health.service";

@Module({
  imports: [AuthModule, ContextModule],
  controllers: [PricingHealthController],
  providers: [PricingHealthService],
})
export class PricingHealthModule {}
