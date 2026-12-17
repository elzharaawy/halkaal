import { index, layout, route, type RouteConfig } from '@react-router/dev/routes';

export default [
  route('login', 'routes/login.tsx'),
  layout('routes/app-layout.tsx', [
    index('routes/overview.tsx'),
    route('locations', 'routes/locations.tsx'),
    route('staff', 'routes/staff.tsx'),
    route('devices', 'routes/devices.tsx'),
    route('switch', 'routes/switch.tsx'),
    route('logout', 'routes/logout.tsx'),
  ]),
] satisfies RouteConfig;
