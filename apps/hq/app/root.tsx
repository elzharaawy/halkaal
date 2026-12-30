import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from 'react-router';
import { useEffect } from 'react';
import { CARRY_OVER_THEME, lookAttributes } from './lib/look';
import { useLook } from './lib/use-look';
import type { Route } from './+types/root';
import './app.css';

export const meta: Route.MetaFunction = () => [{ title: 'Tably HQ' }];

/** Paper is white: a page printed in the dark theme would come out in pale text (and codes nobody can scan). */
function usePrintInLight(dark: boolean) {
  useEffect(() => {
    if (!dark) return;
    const root = document.documentElement.classList;
    const light = () => root.remove('dark');
    const back = () => root.add('dark');
    window.addEventListener('beforeprint', light);
    window.addEventListener('afterprint', back);
    return () => {
      window.removeEventListener('beforeprint', light);
      window.removeEventListener('afterprint', back);
    };
  }, [dark]);
}

export function Layout({ children }: { children: React.ReactNode }) {
  const [look] = useLook();
  usePrintInLight(look.mode === 'dark');
  return (
    <html lang="en-US" {...lookAttributes(look)} suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <script dangerouslySetInnerHTML={{ __html: CARRY_OVER_THEME }} />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const title = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : 'Something went wrong';
  const detail = isRouteErrorResponse(error)
    ? error.data
    : error instanceof Error
      ? error.message
      : null;
  return (
    <main className="mx-auto max-w-80 p-4">
      <h1 className="text-2xl font-semibold">{title}</h1>
      {import.meta.env.DEV && detail ? (
        <pre className="mt-2 overflow-auto text-sm">{String(detail)}</pre>
      ) : null}
    </main>
  );
}
