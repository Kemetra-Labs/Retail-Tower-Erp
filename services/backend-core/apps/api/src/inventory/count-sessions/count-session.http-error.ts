import { BadRequestException, ConflictException } from '@nestjs/common';

import { InvalidCursorError } from '../../common/cursor/opaque-cursor';
import { CountRuleError } from './count-session.rules';

/** Map a pure-rule refusal to the HTTP error of the existing envelope. */
export function toHttp(err: unknown): unknown {
  if (err instanceof InvalidCursorError)
    return new BadRequestException({ code: 'validation_error', message: err.message });
  if (!(err instanceof CountRuleError)) return err;
  if (err.code === 'validation_error') return new BadRequestException(err.message);
  return new ConflictException({ code: err.code, message: err.message });
}
