import type { Invoice, InvoiceOptions } from '@tably/domain';
import { redirect } from 'react-router';
import { InvoiceForm } from '../components/invoice-form';
import { apiOrThrow } from '../lib/api.server';
import { saveDraft } from '../lib/invoices.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/invoice-edit';

export const meta: Route.MetaFunction = () => [{ title: 'Change draft · Tably HQ' }];
export const handle: PageHandle = { section: 'Customers · Invoices', title: 'Change draft' };

export async function loader({ params, context }: Route.LoaderArgs) {
  const invoice = await apiOrThrow<Invoice>(context, `/invoices/${params.id}`);
  if (invoice.status !== 'draft') throw redirect(`/invoices/${invoice.id}`);
  return {
    invoice,
    options: await apiOrThrow<InvoiceOptions>(
      context,
      `/businesses/${invoice.businessId}/invoice-options`,
    ),
  };
}
export async function action({ request, context, params }: Route.ActionArgs) {
  return saveDraft(request, context, params.id);
}

export default function EditInvoice({ loaderData, actionData }: Route.ComponentProps) {
  const { invoice, options } = loaderData;
  return (
    <InvoiceForm
      // Somebody else changed it: start again from theirs.
      key={invoice.version}
      id={invoice.id}
      invoice={invoice}
      options={options}
      error={actionData?.error ?? null}
    />
  );
}
