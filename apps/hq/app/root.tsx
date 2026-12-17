import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from 'react-router';
import type { Route } from './+types/root';
import './app.css';

export const meta: Route.MetaFunction = () => [{ title: 'Tably HQ' }];

// Apply the saved theme before first paint to avoid a light/dark flash.
const themeScript = `try{if(localStorage.getItem('tably-theme')==='dark')document.documentElement.classList.add('dark')}catch(e){}`;

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-GB" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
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
