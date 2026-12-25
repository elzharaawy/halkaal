import type { APIRequestContext } from '@playwright/test';

/**
 * Close whatever drawer earlier tests left open, counting exactly what is expected. Blind count: the
 * shift hides the expected cash, so read it from the owner's X report (managers may run one).
 */
export async function closeOpenDrawer(
  request: APIRequestContext,
  api: string,
  owner: Record<string, string>,
  locationId: string,
) {
  const { shift } = await (
    await request.get(`${api}/locations/${locationId}/shift`, { headers: owner })
  ).json();
  if (!shift) return;
  const x = await (
    await request.get(`${api}/shifts/${shift.id}/report`, { headers: owner })
  ).json();
  await request.post(`${api}/shifts/${shift.id}/count`, {
    headers: owner,
    data: { count: { '1': x.shift.expectedMinor } },
  });
  await request.post(`${api}/shifts/${shift.id}/close`, { headers: owner, data: {} });
}
