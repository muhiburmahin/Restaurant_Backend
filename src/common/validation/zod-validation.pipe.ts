import {
  HttpStatus,
  Injectable,
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';
import type { ZodTypeAny } from 'zod';
import { AppError, ErrorCodes } from '../errors/app-error';
import type { ValidationFieldError } from '../errors/validation-details';

export const MAX_INPUT_DEPTH = 32;
const MAX_INPUT_NODES = 20_000;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function assertSafeString(value: string, fail: (m: string) => never): void {
  if (value.includes('\u0000') || LONE_SURROGATE.test(value)) {
    fail('Request data contains characters that cannot be stored.');
  }
}

function assertSafeInputShape(input: unknown, rootField: string): void {
  const fail = (message: string): never => {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, message, HttpStatus.BAD_REQUEST, [
      { field: rootField, messages: [message] },
    ]);
  };
  const seen = new WeakSet<object>();
  const stack: Array<{ value: unknown; depth: number }> = [
    { value: input, depth: 0 },
  ];
  let nodes = 0;
  while (stack.length > 0) {
    const { value, depth } = stack.pop()!;
    nodes += 1;
    if (nodes > MAX_INPUT_NODES) {
      fail('Request data is too large.');
    }
    if (typeof value === 'string') {
      assertSafeString(value, fail);
      continue;
    }
    if (value === null || typeof value !== 'object') continue;
    if (depth > MAX_INPUT_DEPTH) {
      fail(
        `Request data is nested too deeply (max ${MAX_INPUT_DEPTH} levels).`,
      );
    }
    if (seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) stack.push({ value: item, depth: depth + 1 });
      continue;
    }
    for (const [key, child] of Object.entries(value)) {
      assertSafeString(key, fail);
      if (FORBIDDEN_KEYS.has(key)) {
        fail(`${key} is not a recognized field`);
      }
      stack.push({ value: child, depth: depth + 1 });
    }
  }
}
/**
 * Round 29C: never leak raw Zod defaults ("Expected object, received
 * array", bare "Invalid input" from unions) to the frontend. Schemas
 * carry field-level messages for scalar constraints, but object/array
 * shape mismatches and union failures have no field name to embed at
 * schema-definition time, so translate those defaults here using the
 * issue path. Custom schema messages pass through untouched.
 */
function friendlyIssueMessage(
  issue: { code: string; message: string },
  field: string,
): string {
  const expected = /^Expected (\w+), received \w+$/.exec(issue.message);
  if (expected?.[1]) {
    const article = expected[1] === 'object' || expected[1] === 'array' ? 'an' : 'a';
    return `${field} must be ${article} ${expected[1]}`;
  }
  if (issue.message === 'Required') return `${field} is required`;
  // Bare union default only — a schema errorMap message passes through.
  if (issue.message === 'Invalid input') {
    return `${field} is not valid`;
  }
  return issue.message;
}

@Injectable()
export class ZodValidationPipe implements PipeTransform {
  constructor(private readonly schema: ZodTypeAny) {}

  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    // A missing body/query object is an empty object, so required
    // fields are reported individually instead of one opaque
    // "expected object". Scalar params (@Query('phase')) keep
    // undefined so optional scalar schemas can accept absence.
    const input =
      value === undefined &&
      metadata.data === undefined &&
      (metadata.type === 'body' || metadata.type === 'query')
        ? {}
        : value;
    assertSafeInputShape(input, metadata.data ?? metadata.type ?? 'body');
    const result = this.schema.safeParse(input);
    if (result.success) return result.data;

    const rootField = metadata.data ?? metadata.type ?? 'body';
    const details: ValidationFieldError[] = [];
    const push = (field: string, message: string): void => {
      const existing = details.find((d) => d.field === field);
      if (existing) existing.messages.push(message);
      else details.push({ field, messages: [message] });
    };

    for (const issue of result.error.issues) {
      const path = issue.path.map(String).join('.');
      if (issue.code === 'unrecognized_keys') {
        for (const key of issue.keys) {
          push(
            path ? `${path}.${key}` : key,
            `${key} is not a recognized field`,
          );
        }
      } else {
        push(path || rootField, friendlyIssueMessage(issue, path || rootField));
      }
    }

    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      'Validation failed. Check the highlighted fields.',
      HttpStatus.BAD_REQUEST,
      details,
    );
  }
}
