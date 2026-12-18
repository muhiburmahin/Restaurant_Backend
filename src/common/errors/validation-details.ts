/**
 * The one validation-error `details` shape for the whole API
 * (Round-3 audit finding 6):
 *
 *   details: Array<{ field: string; messages: string[] }>
 *
 * class-validator failures (via the global validation pipe), service
 * `validationError(message, field)` throws (details `{ field }`), and
 * legacy string[] message lists are all normalised to this shape by
 * AllExceptionsFilter, so a frontend highlights fields one way.
 */
export interface ValidationFieldError {
  field: string;
  messages: string[];
}

/** Structural subset of class-validator's ValidationError. */
export interface ClassValidatorErrorLike {
  property: string;
  constraints?: Record<string, string>;
  children?: ClassValidatorErrorLike[];
}

function pushMessage(
  out: ValidationFieldError[],
  field: string,
  message: string,
): void {
  const existing = out.find((e) => e.field === field);
  if (existing) existing.messages.push(message);
  else out.push({ field, messages: [message] });
}

/**
 * Flatten class-validator errors (including nested DTO children) into
 * dotted field paths, e.g. `recipients.0.email`.
 */
export function flattenClassValidatorErrors(
  errors: ClassValidatorErrorLike[],
  parentPath = '',
): ValidationFieldError[] {
  const out: ValidationFieldError[] = [];
  for (const error of errors) {
    const field = parentPath
      ? `${parentPath}.${error.property}`
      : error.property;
    for (const message of Object.values(error.constraints ?? {})) {
      pushMessage(out, field, message);
    }
    if (error.children?.length) {
      for (const child of flattenClassValidatorErrors(error.children, field)) {
        for (const message of child.messages) {
          pushMessage(out, child.field, message);
        }
      }
    }
  }
  return out;
}

/**
 * Best-effort field extraction for a flat class-validator message list
 * (the default ValidationPipe shape, still produced by any pipe that
 * was not created via createAppValidationPipe). Messages in this
 * codebase start with the field name ("email must be an email",
 * "slug must use lowercase..."); unknown-property messages name the
 * property explicitly. Anything unparseable groups under `body`.
 */
export function fieldFromValidationMessage(message: string): string {
  const unknownProperty = /^property (\S+) should not exist/.exec(message);
  if (unknownProperty?.[1]) return unknownProperty[1];
  const leading = /^([a-z_$][\w$]*(?:\.\d+)?(?:\.[a-z_$][\w$]*)*)\s/.exec(
    message,
  );
  if (leading?.[1] && leading[1] !== 'each') return leading[1];
  return 'body';
}

export function groupValidationMessages(
  messages: string[],
): ValidationFieldError[] {
  const out: ValidationFieldError[] = [];
  for (const message of messages) {
    pushMessage(out, fieldFromValidationMessage(message), message);
  }
  return out;
}

function isValidationFieldErrorArray(
  value: unknown,
): value is ValidationFieldError[] {
  return (
    Array.isArray(value) &&
    value.every(
      (v) =>
        typeof v === 'object' &&
        v !== null &&
        typeof (v as ValidationFieldError).field === 'string' &&
        Array.isArray((v as ValidationFieldError).messages),
    )
  );
}

/**
 * Normalise a service-thrown validation `details` payload to the one
 * shape. `{ field }` (shared validationError helper) gains the thrown
 * message; an already-normalised array passes through; anything else
 * is returned untouched so non-validation details are never mangled.
 */
export function normalizeValidationDetails(
  details: unknown,
  message: string,
): unknown {
  if (details === undefined) return undefined;
  if (isValidationFieldErrorArray(details)) return details;
  if (
    typeof details === 'object' &&
    details !== null &&
    typeof (details as { field?: unknown }).field === 'string'
  ) {
    return [
      {
        field: (details as { field: string }).field,
        messages: [message],
      },
    ];
  }
  if (
    Array.isArray(details) &&
    details.every((d) => typeof d === 'string')
  ) {
    return groupValidationMessages(details as string[]);
  }
  return details;
}
