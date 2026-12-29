import { index, route, type RouteConfig } from '@react-router/dev/routes';

export default [
  index('routes/home.tsx'),
  // Not an address a storefront can have (RESERVED_SLUGS).
  route('q/:token', 'routes/quotation.tsx'),
  route(':slug', 'routes/store.tsx'),
  route(':slug/menu', 'routes/live-menu.ts'),
  route(':slug/photos/:id', 'routes/photo.ts'),
  route(':slug/t/:code', 'routes/table.tsx'),
  route(':slug/table-status', 'routes/table-status.ts'),
  route(':slug/orders/:token', 'routes/order-status.tsx'),
] satisfies RouteConfig;
