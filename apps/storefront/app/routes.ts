import { index, route, type RouteConfig } from '@react-router/dev/routes';

export default [index('routes/home.tsx'), route(':slug', 'routes/store.tsx')] satisfies RouteConfig;
