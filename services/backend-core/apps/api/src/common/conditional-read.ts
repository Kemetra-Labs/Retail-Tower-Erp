/**
 * A conditional read on a strong `ETag`: a malformed `If-None-Match` is 400, a matching one is 304 with no body,
 * and both answers carry `Cache-Control: no-cache, private`.
 */
import { BadRequestException } from "@nestjs/common";
import type { Response } from "express";
import type { ZodType } from "zod";

export function readIfNoneMatch(schema: ZodType<string | undefined>, raw: unknown): string | undefined {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestException({ code: "validation_error", message: "If-None-Match is not a valid ETag." });
  }
  return parsed.data;
}

export function sendConditionally<T>(res: Response, etag: string, wanted: string | undefined, body: T): T | undefined {
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", "no-cache, private");
  if (wanted !== etag) return body;
  res.status(304);
  return undefined;
}
