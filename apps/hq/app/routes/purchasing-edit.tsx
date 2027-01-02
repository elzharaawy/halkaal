import type { PurchaseOrder } from '@tably/domain';
import { redirect } from 'react-router';
import { PageHeader, PurchasingTabs } from '../components/bits';
import { PurchaseOrderForm } from '../components/po-form';
import { api, apiOrThrow } from '../lib/api.server';
import { loadInventoryContext } from '../lib/inventory.server';
import { poNumber } from '../lib/purchasing';
import { readPurchaseOrderForm } from '../lib/purchasing.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/purchasing-edit';

export const meta: Route.MetaFunction = () => [{ title: 'Edit purchase order · Tably HQ' }];

export const handle: PageHandle = { section: 'Purchasing', title: 'Edit purchase order' };

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const data = await loadInventoryContext(request, context);
  const order = await apiOrThrow<PurchaseOrder>(context, `/purchase-orders/${params.id}`);
  if (order.status !== 'draft') throw redirect(`/purchasing/${order.id}`);
  return { order, items: data.items, suppliers: data.suppliers };
}

export async function action({ request, context, params }: Route.ActionArgs) {
  const read = readPurchaseOrderForm(await request.formData());
  if ('error' in read) return { error: read.error };
  const result = await api<PurchaseOrder>(context, `/purchase-orders/${params.id}`, {
    method: 'PUT',
    body: read.body,
  });
  if (!result.ok) return { error: result.error?.message ?? 'Something went wrong' };
  return redirect(`/purchasing/${params.id}`);
}

export default function EditPurchaseOrder({ loaderData, actionData }: Route.ComponentProps) {
  return (
    <>
      <PageHeader
        description={`${poNumber(loaderData.order.number)} is a draft: change it until you send it.`}
      />
      <PurchasingTabs />
      <PurchaseOrderForm
        order={loaderData.order}
        items={loaderData.items}
        suppliers={loaderData.suppliers}
        error={actionData?.error}
      />
    </>
  );
}
