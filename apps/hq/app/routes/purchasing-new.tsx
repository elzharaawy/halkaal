import type { PurchaseOrder } from '@tably/domain';
import { redirect } from 'react-router';
import { PageHeader, PurchasingTabs } from '../components/bits';
import { PurchaseOrderForm } from '../components/po-form';
import { api } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { readPurchaseOrderForm } from '../lib/purchasing.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/purchasing-new';

export const meta: Route.MetaFunction = () => [{ title: 'New purchase order · Tably HQ' }];

export const handle: PageHandle = { section: 'Purchasing', title: 'New purchase order' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  // Reorder on the dashboard names an item: the order starts with enough of it to reach its par level.
  const item = data.items.find(
    (i) => i.id === new URL(request.url).searchParams.get('item') && i.isActive && !i.isPrepared,
  );
  const held = data.levels.find((l) => l.stockItemId === item?.id)?.qtyMilli ?? 0;
  return {
    startWith: item
      ? { stockItemId: item.id, needMilli: Math.max(0, (item.parMilli ?? 0) - held) }
      : undefined,
    locationId: data.locationId,
    locationName: data.locationName,
    items: data.items,
    suppliers: data.suppliers,
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  const read = readPurchaseOrderForm(form);
  if ('error' in read) return { error: read.error };
  const data = await loadInventoryContext(request, context);
  const result = await api<PurchaseOrder>(
    context,
    `/locations/${data.locationId}/purchase-orders`,
    {
      method: 'POST',
      body: read.body,
    },
  );
  if (!result.ok) return { error: result.error?.message ?? 'Something went wrong' };
  return redirect(`/purchasing/${result.data.id}`);
}

export default function NewPurchaseOrder({ loaderData, actionData }: Route.ComponentProps) {
  return (
    <>
      <PageHeader
        description={`An order to a supplier for ${loaderData.locationName}. Nothing is booked until the goods arrive.`}
      />
      <PurchasingTabs />
      <PurchaseOrderForm
        items={loaderData.items}
        suppliers={loaderData.suppliers}
        startWith={loaderData.startWith}
        error={actionData?.error}
      />
    </>
  );
}
