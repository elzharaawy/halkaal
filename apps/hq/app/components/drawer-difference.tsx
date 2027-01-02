import { StatusPill } from '@tably/ui';
import { signedMoney } from '../lib/reports';

/** Over or short against what was expected; exact reads as "Even". */
export function DrawerDifference({ minor }: { minor: number }) {
  if (minor === 0) return <StatusPill tone="success">Even</StatusPill>;
  return (
    <StatusPill tone={minor < 0 ? 'danger' : 'warning'}>
      {signedMoney(minor)} {minor < 0 ? 'short' : 'over'}
    </StatusPill>
  );
}
