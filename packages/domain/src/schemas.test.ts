import { describe, expect, it } from 'vitest';
import { loginRequestSchema, pinSchema } from './schemas';

describe('schemas', () => {
  it('normalises email to lower case', () => {
    const parsed = loginRequestSchema.parse({ email: 'Owner@Harbour.TEST', password: 'x' });
    expect(parsed.email).toBe('owner@harbour.test');
  });

  it('validates PINs', () => {
    expect(pinSchema.safeParse('1234').success).toBe(true);
    expect(pinSchema.safeParse('123456').success).toBe(true);
    expect(pinSchema.safeParse('123').success).toBe(false);
    expect(pinSchema.safeParse('12a4').success).toBe(false);
  });
});
