/**
 * ErpnextItemSetupModule — RTV-147: giving products their ERPNext Items (tables of 0192). The Connector's feed
 * (`erpnext-connector/item-setup-feed.yaml`) and the owner's page (`console-item-setup.openapi.yaml`). Off for every
 * tenant until its owner starts a check, and creating nothing until the platform approves it.
 */
import { Module } from "@nestjs/common";

import { PlatformAdminGuard } from "../../audit";
import { AuditModule } from "../../audit/audit.module";
import { RolesGuard } from "../../auth";
import { AuthModule } from "../../auth/auth.module";
import { AllStoreAccessGuard } from "../../context";
import { ContextModule } from "../../context/context.module";
import { ErpnextItemMapModule } from "../erpnext-item-map/erpnext-item-map.module";
import { ItemSetupConsoleController, ItemSetupPlatformController } from "./item-setup-console.controller";
import { ItemSetupConsoleService } from "./item-setup-console.service";
import { ItemSetupFeedController } from "./item-setup-feed.controller";
import { ItemSetupFeedService } from "./item-setup-feed.service";

@Module({
  imports: [AuthModule, AuditModule, ContextModule, ErpnextItemMapModule],
  controllers: [ItemSetupFeedController, ItemSetupConsoleController, ItemSetupPlatformController],
  providers: [ItemSetupFeedService, ItemSetupConsoleService, RolesGuard, PlatformAdminGuard, AllStoreAccessGuard],
})
export class ErpnextItemSetupModule {}
