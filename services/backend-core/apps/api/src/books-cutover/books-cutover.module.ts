/**
 * BooksCutoverModule — RT-1702 (W10 RT-1684 slice II): the tenant's books cutover and opening balance batch
 * (`console-books-cutover.openapi.yaml` 1.5.0-draft) on the 0158 schema, which the catalog owns with the posting feed.
 * Lab and synthetic tenants only (`BooksCutoverGateGuard`, owner decision RT-1684 comment 19798).
 *
 * Imports:
 *   - `AuthModule`    — `PG_POOL` and the session repositories of `SessionOnlyAdminGuard`.
 *   - `ContextModule` — `TenantContextGuard` and `MembershipRepository` (the owner gate).
 *   - `AuditModule`   — the `AuditEmitterInterceptor` the read decorator uses.
 */
import { Module } from "@nestjs/common";

import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { ContextModule } from "../context/context.module";
import { BooksCutoverOwnerGuard } from "./books-cutover-owner.guard";
import { BooksCutoverController } from "./books-cutover.controller";
import { BooksCutoverGateGuard } from "./books-cutover.gate";
import { BooksCutoverService } from "./books-cutover.service";
import { ERP_BOOKS_READER } from "./books-start.erp-reader";
import { BooksStartRecordingGuard } from "./books-start-recording.guard";
import { BooksStartController } from "./books-start.controller";
import { BooksStartService } from "./books-start.service";
import { BOOKS_START_ERP_READER, BOOKS_START_RECORDING, BOOKS_START_RECORDING_DEFAULT } from "./books-start.settings";

@Module({
  imports: [AuthModule, AuditModule, ContextModule],
  controllers: [BooksCutoverController, BooksStartController],
  providers: [
    BooksCutoverService,
    BooksCutoverOwnerGuard,
    BooksCutoverGateGuard,
    BooksStartService,
    BooksStartRecordingGuard,
    { provide: BOOKS_START_RECORDING, useValue: BOOKS_START_RECORDING_DEFAULT },
    { provide: BOOKS_START_ERP_READER, useValue: ERP_BOOKS_READER },
  ],
})
export class BooksCutoverModule {}
