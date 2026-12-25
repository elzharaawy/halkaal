import { Outlet } from 'react-router';
import { RouteError } from '../components/route-error';
import type { Route } from './+types/page-frame';

/** Around every page and inside the layout: a refused or failed page is explained with the sidebar still there. */
export default function PageFrame() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <RouteError error={error} />;
}
