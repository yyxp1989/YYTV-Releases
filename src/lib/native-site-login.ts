import { timingSafeEqual } from 'node:crypto';

export function hasNativeSiteLoginAccess(request: Request) {
  const expected = process.env.LIBRETV_BOOK_LOGIN_TOKEN ?? '';
  const supplied = request.headers.get('x-yytv-book-login') ?? '';
  return /^[a-f0-9]{64}$/.test(expected) && /^[a-f0-9]{64}$/.test(supplied) &&
    timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}
