import { PUBLIC_PHOTO_CACHE } from '@tably/domain';
import { publicPhoto } from '../lib/api.server';
import type { Route } from './+types/photo';

/** A photo on this storefront's menu, through this server like everything else. The API says which may be seen. */
export async function loader({ params, request }: Route.LoaderArgs) {
  const size = new URL(request.url).searchParams.get('size') === 'full' ? 'full' : 'thumb';
  const photo = /^[0-9a-f-]{36}$/.test(params.id)
    ? await publicPhoto(params.slug, params.id, size)
    : null;
  if (!photo) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return new Response(photo.data, {
    headers: {
      'Content-Type': photo.type,
      'Cache-Control': PUBLIC_PHOTO_CACHE,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
