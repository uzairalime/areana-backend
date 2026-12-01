import { User } from '@prisma/client';

export function isProfileCompleted(user: Pick<User, 'name' | 'phone'>): boolean {
  return Boolean(user.name?.trim() && user.phone?.trim());
}
