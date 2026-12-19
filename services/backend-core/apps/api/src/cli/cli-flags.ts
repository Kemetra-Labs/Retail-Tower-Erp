/**
 * The flag reader of the operator CLIs: flag → value (a bare flag maps to ""), or null on any
 * unknown, repeated or valueless flag.
 */
export function readFlags(
  rest: readonly string[],
  valued: ReadonlySet<string>,
  bare: ReadonlySet<string> = new Set(),
): Map<string, string> | null {
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]!;
    if (flags.has(flag)) return null;
    if (bare.has(flag)) flags.set(flag, "");
    else if (valued.has(flag) && rest[i + 1] !== undefined) flags.set(flag, rest[++i]!);
    else return null;
  }
  return flags;
}
