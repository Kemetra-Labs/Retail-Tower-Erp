/**
 * RTV-81: while recording a books start date is switched off (`BOOKS_START_RECORDING`), the write is the same
 * non-disclosing 404 as a closed deployment gate, before the role is read.
 */
import { type CanActivate, Inject, Injectable, NotFoundException } from "@nestjs/common";

import { BOOKS_CUTOVER_NOT_FOUND } from "./books-cutover.gate";
import { BOOKS_START_RECORDING } from "./books-start.settings";

@Injectable()
export class BooksStartRecordingGuard implements CanActivate {
  constructor(@Inject(BOOKS_START_RECORDING) private readonly enabled: boolean) {}

  canActivate(): boolean {
    if (this.enabled) return true;
    throw new NotFoundException(BOOKS_CUTOVER_NOT_FOUND);
  }
}
