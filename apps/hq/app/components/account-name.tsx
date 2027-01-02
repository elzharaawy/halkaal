import type { NamedAccount } from '@tably/domain';
import { Link } from 'react-router';
import { useViewer } from './bits';

/** "2300 Accounts payable", which opens the ledger for people who may see the books of all locations. */
export function AccountName({ account }: { account: NamedAccount }) {
  const { permissions, locationId } = useViewer();
  const name = `${account.code} ${account.name}`;
  return permissions.includes('finance:view') && locationId === null ? (
    <Link to={`/finance/ledger?account=${account.id}`} className="text-primary hover:underline">
      {name}
    </Link>
  ) : (
    <>{name}</>
  );
}
