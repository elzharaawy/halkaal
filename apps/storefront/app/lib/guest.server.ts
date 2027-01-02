/** The guest's address, passed on so the API's rate limits count guests (when it trusts this server). */
export function guestAddress(request: Request): Record<string, string> {
  const forwarded = request.headers.get('x-forwarded-for');
  return forwarded ? { 'x-forwarded-for': forwarded } : {};
}
