import { newId, type InvoiceOptions } from '@tably/domain';
import { InvoiceForm } from '../components/invoice-form';
import { apiOrThrow } from '../lib/api.server';
import { businessOf } from '../lib/customers.server';
import { saveDraft } from '../lib/invoices.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/invoice-new';

export const meta: Route.MetaFunction = () => [{ title: 'New invoice · Tably HQ' }];
export const handle: PageHandle = { section: 'Customers · Invoices', title: 'New invoice' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { businessId, locationId } = await businessOf(request, context);
  const query = new URL(request.url).searchParams;
  return {
    id: newId(),
    options: await apiOrThrow<InvoiceOptions>(context, `/businesses/${businessId}/invoice-options`),
    start: {
      customerId: query.get('customer'),
      kind: query.get('for') === 'bills' ? ('bills' as const) : ('sale' as const),
      locationId,
    },
  };
}
export async function action({ request, context }: Route.ActionArgs) {
  return saveDraft(request, context, null);
}

export default function NewInvoice({ loaderData, actionData }: Route.ComponentProps) {
  // The first id stays: the page's data is read again after a refused save.
  return <InvoiceForm {...loaderData} error={actionData?.error ?? null} />;
}
