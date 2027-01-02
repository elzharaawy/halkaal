import {
  Avatar,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
} from '@tably/ui';
import { LogOut, UserRound } from 'lucide-react';
import { Link, useSubmit } from 'react-router';

/** The person signed in: their name, their profile, and out. */
export function AccountMenu({ name, role }: { name: string; role: string }) {
  const submit = useSubmit();
  return (
    <Menu>
      <MenuTrigger
        aria-label={`Your account, ${name}`}
        className="flex size-4.5 shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <Avatar name={name} tone="primary" size="sm" />
      </MenuTrigger>
      <MenuContent className="min-w-28 max-w-40">
        <MenuLabel>
          <span className="block truncate font-medium">{name}</span>
          <span className="block truncate text-caption capitalize text-muted-foreground">
            {role}
          </span>
        </MenuLabel>
        <MenuSeparator />
        <MenuItem asChild>
          <Link to="/settings/profile">
            <UserRound aria-hidden /> Your profile
          </Link>
        </MenuItem>
        <MenuItem onSelect={() => void submit(null, { method: 'post', action: '/logout' })}>
          <LogOut aria-hidden /> Sign out
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
