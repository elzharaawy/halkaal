import { index, layout, route, type RouteConfig } from '@react-router/dev/routes';

export default [
  route('login', 'routes/login.tsx'),
  layout('routes/app-layout.tsx', [
    index('routes/overview.tsx'),
    route('locations', 'routes/locations.tsx'),
    route('staff', 'routes/staff.tsx'),
    route('devices', 'routes/devices.tsx'),
    route('devices/relay', 'routes/devices-relay.tsx'),
    route('devices/sync', 'routes/devices-sync.tsx'),
    route('devices/updates', 'routes/devices-updates.tsx'),
    route('menu', 'routes/menu.tsx'),
    route('menu/modifiers', 'routes/menu-modifiers.tsx'),
    route('menu/setup', 'routes/menu-setup.tsx'),
    route('settings', 'routes/settings.tsx'),
    route('switch', 'routes/switch.tsx'),
    route('relay-status', 'routes/relay-status.ts'),
    route('logout', 'routes/logout.tsx'),
  ]),
] satisfies RouteConfig;
