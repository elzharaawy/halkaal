import { Links, Meta, Outlet, Scripts, ScrollRestoration } from 'react-router';
import { useNonce } from './lib/nonce';
import './app.css';

export function Layout({ children }: { children: React.ReactNode }) {
  // The server entry's per-page nonce: React Router's inline scripts carry it, so the CSP needs no 'unsafe-inline'.
  const nonce = useNonce();
  return (
    <html lang="en-US">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration nonce={nonce} />
        <Scripts nonce={nonce} />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}
