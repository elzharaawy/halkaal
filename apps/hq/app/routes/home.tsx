import { format, money } from '@tably/domain';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Modal,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  Sidebar,
  SidebarFooter,
  SidebarHeader,
  SidebarItem,
  SidebarNav,
  SidebarSection,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import {
  BookOpen,
  Building2,
  LayoutDashboard,
  MapPin,
  Moon,
  Plus,
  Settings,
  Sun,
  Users,
  UtensilsCrossed,
} from 'lucide-react';
import { useState } from 'react';

export function meta() {
  return [{ title: 'Tably HQ' }];
}

// Phase 0 placeholder data, mirroring the dev seed. Real data arrives with HQ sign-in in phase 1.
const LOCATIONS = [
  { name: 'Camden High St', business: "Nonna's Kitchen", status: 'online', terminals: 1, today: 0 },
] as const;

function ThemeToggle() {
  const [dark, setDark] = useState(
    () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark'),
  );
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle('dark', next);
    localStorage.setItem('tably-theme', next ? 'dark' : 'light');
    setDark(next);
  };
  return (
    <Button variant="ghost" size="icon" onClick={toggle} aria-label="Toggle dark mode">
      {dark ? <Sun /> : <Moon />}
    </Button>
  );
}

export default function Home() {
  return (
    <div className="flex h-dvh">
      <Sidebar>
        <SidebarHeader>
          <div className="flex size-4 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <UtensilsCrossed className="size-2" aria-hidden />
          </div>
          <div className="flex flex-col leading-tight">
            <span className="text-sm font-semibold">Tably HQ</span>
            <span className="text-xs text-muted-foreground">Harbour Hospitality Group</span>
          </div>
        </SidebarHeader>
        <SidebarNav>
          <SidebarItem href="#" icon={<LayoutDashboard />}>
            Overview
          </SidebarItem>
          <SidebarItem href="#" icon={<MapPin />} active>
            Locations
          </SidebarItem>
          <SidebarItem href="#" icon={<Users />}>
            Staff
          </SidebarItem>
          <SidebarSection title="Finance">
            <SidebarItem href="#" icon={<BookOpen />}>
              Ledger
            </SidebarItem>
          </SidebarSection>
        </SidebarNav>
        <SidebarFooter>
          <SidebarItem href="#" icon={<Settings />}>
            Settings
          </SidebarItem>
        </SidebarFooter>
      </Sidebar>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-8 items-center justify-between border-b px-3">
          <div className="flex items-center gap-1 text-sm text-muted-foreground">
            <Building2 className="size-2" aria-hidden /> Nonna&apos;s Kitchen
          </div>
          <ThemeToggle />
        </header>

        <div className="flex flex-col gap-3 overflow-auto p-3">
          <div className="flex items-end justify-between gap-2">
            <div>
              <h1 className="text-2xl font-semibold">Locations</h1>
              <p className="text-sm text-muted-foreground">
                Venues in this business and how their devices are doing.
              </p>
            </div>
            <AddLocation />
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <Stat title="Sales today" value={format(money(0))} note="Ledger connected" />
            <Stat title="Open orders" value="0" note="Across all venues" />
            <Stat title="Devices online" value="1" note="Relay + terminal" />
          </div>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Location</TableHead>
                <TableHead>Business</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Terminals</TableHead>
                <TableHead className="text-right">Sales today</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {LOCATIONS.map((l) => (
                <TableRow key={l.name}>
                  <TableCell className="font-medium">{l.name}</TableCell>
                  <TableCell>{l.business}</TableCell>
                  <TableCell>
                    <StatusPill tone="success">Online</StatusPill>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{l.terminals}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {format(money(l.today))}
                  </TableCell>
                  <TableCell className="text-right">
                    <LocationDetails name={l.name} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </main>
    </div>
  );
}

function Stat({ title, value, note }: { title: string; value: string; note: string }) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{title}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      <CardContent>
        <Badge tone="primary">{note}</Badge>
      </CardContent>
    </Card>
  );
}

function AddLocation() {
  return (
    <Modal>
      <ModalTrigger asChild>
        <Button>
          <Plus aria-hidden /> Add location
        </Button>
      </ModalTrigger>
      <ModalContent
        title="Add location"
        description="Placeholder form: creating locations arrives in phase 1."
      >
        <form className="grid gap-2" onSubmit={(e) => e.preventDefault()}>
          <div className="grid gap-0.5">
            <Label htmlFor="loc-name">Name</Label>
            <Input id="loc-name" placeholder="e.g. Islington Upper St" />
          </div>
          <div className="grid gap-0.5">
            <Label htmlFor="loc-tz">Time zone</Label>
            <Select defaultValue="Europe/London">
              <SelectTrigger id="loc-tz">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Europe/London">Europe/London</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <ModalFooter>
            <ModalClose asChild>
              <Button variant="outline">Cancel</Button>
            </ModalClose>
            <Button type="submit" disabled>
              Save
            </Button>
          </ModalFooter>
        </form>
      </ModalContent>
    </Modal>
  );
}

function LocationDetails({ name }: { name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Details
      </Button>
      <SheetContent title={name} description="Location details (placeholder)">
        <dl className="grid grid-cols-2 gap-1 text-sm">
          <dt className="text-muted-foreground">Time zone</dt>
          <dd>Europe/London</dd>
          <dt className="text-muted-foreground">Currency</dt>
          <dd>GBP</dd>
          <dt className="text-muted-foreground">Relay</dt>
          <dd>
            <StatusPill tone="success">Connected</StatusPill>
          </dd>
        </dl>
      </SheetContent>
    </Sheet>
  );
}
