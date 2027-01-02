import { Button, cn } from '@tably/ui';
import { Search } from 'lucide-react';
import { Form, useSearchParams } from 'react-router';
import { selectClass } from './po-form';

/** A search box over a list: the other search params stay, the page starts again from the first. */
export function ListSearch({
  id,
  label,
  placeholder,
}: {
  id: string;
  label: string;
  placeholder: string;
}) {
  const [params] = useSearchParams();
  const value = params.get('q') ?? '';
  return (
    <Form method="get" role="search" className="flex items-center gap-1" key={value}>
      {[...params].map(([k, v]) =>
        k === 'q' || k === 'offset' ? null : <input key={k} type="hidden" name={k} value={v} />,
      )}
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        id={id}
        name="q"
        type="search"
        maxLength={40}
        defaultValue={value}
        placeholder={placeholder}
        className={cn(selectClass, 'w-28')}
      />
      <Button type="submit" variant="outline" size="sm" aria-label="Search">
        <Search aria-hidden />
      </Button>
    </Form>
  );
}
