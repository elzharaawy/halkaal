import { newId, type QuotationOptions } from '@tably/domain';
import { QuotationForm } from '../components/quotation-form';
import { apiOrThrow } from '../lib/api.server';
import { businessOf } from '../lib/customers.server';
import { saveQuotation } from '../lib/quotations.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/quotation-new';

export const meta: Route.MetaFunction = () => [{ title: 'New quotation · Tably HQ' }];
export const handle: PageHandle = { section: 'Customers · Quotations', title: 'New quotation' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { businessId, locationId } = await businessOf(request, context);
  return {
    id: newId(),
    options: await apiOrThrow<QuotationOptions>(
      context,
      `/businesses/${businessId}/quotation-options`,
    ),
    start: { customerId: new URL(request.url).searchParams.get('customer'), locationId },
  };
}
export async function action({ request, context }: Route.ActionArgs) {
  return saveQuotation(request, context, null);
}

export default function NewQuotation({ loaderData, actionData }: Route.ComponentProps) {
  return <QuotationForm {...loaderData} error={actionData?.error ?? null} />;
}
