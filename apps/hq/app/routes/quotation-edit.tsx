import type { Quotation, QuotationOptions } from '@tably/domain';
import { redirect } from 'react-router';
import { QuotationForm } from '../components/quotation-form';
import { apiOrThrow } from '../lib/api.server';
import { saveQuotation } from '../lib/quotations.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/quotation-edit';

export const meta: Route.MetaFunction = () => [{ title: 'Change quotation · Tably HQ' }];
export const handle: PageHandle = { section: 'Customers · Quotations', title: 'Change quotation' };

export async function loader({ params, context }: Route.LoaderArgs) {
  const quotation = await apiOrThrow<Quotation>(context, `/quotations/${params.id}`);
  if (['accepted', 'withdrawn', 'discarded'].includes(quotation.state))
    throw redirect(`/quotations/${quotation.id}`);
  return {
    quotation,
    options: await apiOrThrow<QuotationOptions>(
      context,
      `/businesses/${quotation.businessId}/quotation-options`,
    ),
  };
}
export async function action({ request, context, params }: Route.ActionArgs) {
  return saveQuotation(request, context, params.id);
}

export default function EditQuotation({ loaderData, actionData }: Route.ComponentProps) {
  const { quotation, options } = loaderData;
  return (
    <QuotationForm
      // Somebody else changed it: start again from theirs.
      key={quotation.revision}
      id={quotation.id}
      quotation={quotation}
      options={options}
      error={actionData?.error ?? null}
    />
  );
}
