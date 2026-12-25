import type { PosMenu } from '@tably/domain';
import { describe, expect, it, vi } from 'vitest';
import { TerminalDb } from './local-db';
import { PhotoCache } from './photos';

const menuOf = (...photoIds: (string | null)[]) =>
  ({ categories: [{ items: photoIds.map((photoId) => ({ photoId })) }] }) as unknown as PosMenu;
const picture = (text: string) => ({
  type: 'image/webp',
  data: new TextEncoder().encode(text).buffer as ArrayBuffer,
});

describe('photos on the tablet', () => {
  it('fetches each once, two at a time, and shows them from the tablet after a restart offline', async () => {
    const db = new TerminalDb(`photos-${Math.random()}`);
    let now = 0;
    let most = 0;
    const load = vi.fn(async (id: string) => {
      most = Math.max(most, ++now);
      await new Promise((done) => setTimeout(done, 2));
      now -= 1;
      return picture(id);
    });
    const cache = new PhotoCache(db, load);
    const menu = menuOf('a', 'b', null, 'c', 'd', 'a');
    await cache.menu(menu);
    expect(cache.get('d')).toBeNull(); // the screen is up before the pictures
    await vi.waitFor(() => expect(cache.get('d')).toMatch(/^blob:/));
    await cache.menu(menu);
    expect(load).toHaveBeenCalledTimes(4);
    expect(most).toBe(2);
    await vi.waitFor(async () => expect(await db.photos.count()).toBe(4));

    const offline = vi.fn().mockRejectedValue(new Error('no connection'));
    const again = new PhotoCache(db, offline);
    await again.menu(menu);
    expect(again.get('a')).toMatch(/^blob:/);
    expect(offline).not.toHaveBeenCalled();
    db.close();
  });

  it('forgets a replaced photo, keeps the logo, and does not keep asking for one that is gone', async () => {
    const db = new TerminalDb(`photos-${Math.random()}`);
    const load = vi.fn((id: string) => Promise.resolve(id === 'gone' ? null : picture(id)));
    const cache = new PhotoCache(db, load);
    await cache.logo('logo');
    await cache.menu(menuOf('old', 'gone'));
    await vi.waitFor(async () => expect(await db.photos.count()).toBe(2));
    await cache.menu(menuOf('new', 'gone'));
    await vi.waitFor(() => expect(cache.get('new')).not.toBeNull());
    expect(cache.get('old')).toBeNull();
    expect(cache.get('logo')).not.toBeNull();
    expect(load.mock.calls.filter(([id]) => id === 'gone')).toHaveLength(1);
    await vi.waitFor(async () =>
      expect((await db.photos.toCollection().primaryKeys()).sort()).toEqual(['logo', 'new']),
    );
    db.close();
  });
});
