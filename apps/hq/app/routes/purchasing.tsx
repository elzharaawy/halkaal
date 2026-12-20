import { redirect } from 'react-router';
import type { Route } from './+types/purchasing';

// Purchase orders arrive with slice 3 of docs/phase-4-plan.md; until then purchasing opens on suppliers.
export function loader(_: Route.LoaderArgs) {
  return redirect('/purchasing/suppliers');
}
