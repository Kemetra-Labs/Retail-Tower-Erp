/** A signed-in staff member, already checked (RTV-58). Only `check` makes one, so holding one is the proof. */
import { ForbiddenException, UnauthorizedException } from "@nestjs/common";

import type { Principal } from "../auth";
import type { MembershipRepository } from "../context";

export class StaffCaller {
  /** Private, so TypeScript takes no look-alike object. */
  readonly #userId: string;

  private constructor(userId: string) {
    this.#userId = userId;
  }

  get userId(): string {
    return this.#userId;
  }

  static async check(memberships: MembershipRepository, principal: Principal | undefined): Promise<StaffCaller> {
    if (principal?.kind !== "session") throw new UnauthorizedException("Unauthorized");
    if (!(await memberships.isPlatformAdmin(principal.userId))) {
      throw new ForbiddenException({ code: "forbidden", message: "Platform admin required" });
    }
    return new StaffCaller(principal.userId);
  }
}
