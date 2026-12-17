import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@tably/ui';
import { CalendarDays, UtensilsCrossed } from 'lucide-react';

export function meta() {
  return [
    { title: "Nonna's Kitchen · Camden High St" },
    { name: 'description', content: 'Guest website powered by Tably (placeholder).' },
  ];
}

/** Guest-facing website. Phase 0 placeholder: menus, ordering and bookings come later. */
export default function Home() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-90 flex-col items-center justify-center gap-4 p-3 text-center">
      <div className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
        <UtensilsCrossed className="size-4" aria-hidden />
      </div>
      <div className="flex flex-col gap-1">
        <h1 className="text-4xl font-semibold tracking-tight">Nonna&apos;s Kitchen</h1>
        <p className="text-muted-foreground">Camden High St · Fresh pasta, made every morning</p>
      </div>
      <Card className="w-full text-left">
        <CardHeader>
          <CardTitle>Online ordering is coming soon</CardTitle>
          <CardDescription>This storefront is a placeholder in Tably phase 0.</CardDescription>
        </CardHeader>
        <CardContent className="flex gap-1">
          <Button disabled>
            <CalendarDays aria-hidden /> Book a table
          </Button>
          <Button variant="outline" disabled>
            View menu
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
