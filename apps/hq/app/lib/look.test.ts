import { describe, expect, it } from 'vitest';
import { DEFAULT_LOOK, lookCookie, readLook } from './look';

describe('the look cookie', () => {
  it('is read back as it was written, among other cookies', () => {
    const cookie = lookCookie({ sidebar: 'collapsed' }, true);
    expect(cookie).toMatch(/; Path=\/; Max-Age=31536000; SameSite=Lax; Secure$/);
    expect(readLook(`tably_location=abc; ${cookie.split(';')[0]}; x=y`)).toEqual({
      sidebar: 'collapsed',
    });
    expect(lookCookie(DEFAULT_LOOK, false)).not.toContain('Secure');
  });

  it('takes nothing that is not in its lists', () => {
    for (const value of [
      '',
      '%',
      '%E0%A4%A',
      'sidebar%3Dhidden',
      'sidebar%3D%3Cscript%3E',
      '__proto__%3Dx',
    ])
      expect(readLook(`tably_look=${value}`)).toEqual(DEFAULT_LOOK);
    expect(readLook(null)).toEqual(DEFAULT_LOOK);
  });
});
