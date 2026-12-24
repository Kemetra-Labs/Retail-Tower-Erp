import { Module } from "@nestjs/common";

import { AuthModule } from "../auth/auth.module";
import { EmailModule } from "../email";
import { ContextModule } from "../context/context.module";
import { RolesGuard } from "../auth/roles.guard";
import { MembershipsController } from "./memberships.controller";
import { MembershipsRepository } from "./memberships.repository";
import { MembershipsService } from "./memberships.service";
import { MembershipHierarchy } from "./membership-hierarchy";
import { FirstOwnerAcceptGate } from "./first-owner.accept-gate";
import { FirstOwnerInvitationController } from "./first-owner-invitation.controller";
import { FirstOwnerInvitationService } from "./first-owner-invitation.service";
import { OwnerRecoveryController } from "./owner-recovery.controller";
import { OwnerRecoveryService } from "./owner-recovery.service";
import { InvitationAcceptController } from "./invitation-accept.controller";
import { InvitationsController } from "./invitations.controller";
import { InvitationsRepository } from "./invitations.repository";
import { InvitationsService } from "./invitations.service";
import { IdempotencyModule } from "../idempotency/idempotency.module";
import { operatorTokenVerifierFactory } from "../auth/identity-provider.factory";
import { OPERATOR_TOKEN_VERIFIER } from "../auth/operator-token-verifier";

@Module({
  imports: [AuthModule, ContextModule, EmailModule, IdempotencyModule],
  controllers: [MembershipsController, InvitationsController, InvitationAcceptController, FirstOwnerInvitationController, OwnerRecoveryController],
  providers: [
    // RT-937: verifies the identity provider's session token during a NEW invitee's
    // provisioning (the configured provider's verifier; EXTERNAL_CREDENTIAL_PORT and
    // AuthService come from AuthModule).
    { provide: OPERATOR_TOKEN_VERIFIER, useFactory: operatorTokenVerifierFactory },
    MembershipsRepository,
    MembershipsService,
    // RT-1028: the role hierarchy shared by PATCH, DELETE and invite.
    MembershipHierarchy,
    InvitationsRepository,
    InvitationsService,
    // RTV-58: staff invite a shop's first owner.
    FirstOwnerAcceptGate,
    FirstOwnerInvitationService,
    // RTV-58: staff restore a lost owner.
    OwnerRecoveryService,
    RolesGuard,
  ],
})
export class MembershipsModule {}
