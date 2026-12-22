import { describe, expect, it } from 'vitest';
import { securityHeaders } from './security';

describe('storefront security headers', () => {
  it('allows scripts only from the site with the nonce, and never framing', () => {
    const h = securityHeaders('abc123');
    const csp = h['Content-Security-Policy']!;
    const script = csp.split('; ').find((d) => d.startsWith('script-src'));
    expect(script).toBe("script-src 'self' 'nonce-abc123'");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(h['Strict-Transport-Security']).toMatch(/max-age=\d+/);
  });

  it('leaves the CSP to production builds (the dev server injects unsigned scripts)', () => {
    expect(securityHeaders('x', { dev: true })['Content-Security-Policy']).toBeUndefined();
  });
});
