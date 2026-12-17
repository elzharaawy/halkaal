import { describe, expect, it } from 'vitest';
import { isUuid, isUuidV7, newId } from './ids';

describe('ids', () => {
  it('generates UUIDv7 ids', () => {
    const id = newId();
    expect(isUuid(id)).toBe(true);
    expect(isUuidV7(id)).toBe(true);
  });

  it('generates time-ordered ids', () => {
    const ids = Array.from({ length: 50 }, () => newId());
    expect([...ids].sort()).toEqual(ids);
  });

  it('rejects non-uuids', () => {
    expect(isUuid('nope')).toBe(false);
    expect(isUuidV7('0190f0c8-0000-4000-8000-000000000000')).toBe(false);
  });
});
