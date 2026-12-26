/**
 * Canonical IANA time-zone shape rule shared by `apps/api` (`stores/timezone.ts`)
 * and `@data-pulse-2/db` pricing resolution (spec 038 / RT-401).
 */
export const IANA_TIMEZONE_PATTERN =
  "^(UTC|(Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)(/[A-Za-z0-9_+-]+){1,2})$";
const IANA_TIMEZONE = new RegExp(IANA_TIMEZONE_PATTERN);

/** The `IanaTimezone` contract shape (stage 1). */
export function isIanaTimezoneShape(value: string): boolean {
  return IANA_TIMEZONE.test(value);
}
