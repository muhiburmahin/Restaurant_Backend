import { Matches, registerDecorator, type ValidationOptions } from 'class-validator';
import { SLUG_MESSAGE } from '../../restaurant-config/dto/shared';
import { SLUG_PATTERN } from '../../../common/dto/validators';
import { isSafeImageUrl } from '../../../common/utils/security.util';

export { isSafeImageUrl };

export const slug = () => Matches(SLUG_PATTERN, { message: SLUG_MESSAGE });

export function IsSafeImageUrl(validationOptions?: ValidationOptions) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: 'isSafeImageUrl',
      target: object.constructor,
      propertyName,
      options: {
        message:
          'imageUrl must be an https/http URL or a site-relative path (other schemes are not allowed)',
        ...validationOptions,
      },
      validator: { validate: (value: unknown) => isSafeImageUrl(value) },
    });
  };
}
