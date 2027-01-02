import { Button } from '@tably/ui';
import { Link } from 'react-router';
import { useQueryLink } from './sales-report-bar';

/** "51–100 of 230" with Newer and Older, for a list that comes in pages (`?offset=`); nothing when it fits on one. */
export function Pager({
  list,
  shown,
}: {
  list: { total: number; offset: number; limit: number };
  shown: number;
}) {
  const link = useQueryLink();
  const { total, offset, limit } = list;
  if (total <= limit && offset === 0) return null;
  const last = offset + shown;
  return (
    <div className="flex items-center justify-end gap-2">
      <p className="text-body text-muted-foreground">
        {shown ? `${offset + 1}–${last} of ${total}` : `${total} in all`}
      </p>
      {offset > 0 ? (
        <Button asChild variant="outline" size="sm">
          <Link to={link({ offset: String(Math.max(0, offset - limit)) })}>Newer</Link>
        </Button>
      ) : null}
      {last < total ? (
        <Button asChild variant="outline" size="sm">
          <Link to={link({ offset: String(last) })}>Older</Link>
        </Button>
      ) : null}
    </div>
  );
}
