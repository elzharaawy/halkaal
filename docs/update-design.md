# Design Update: HQ Top Bar & Notifications Popover

Downloaded from Figma file `E8teO7Pse50ZCuUvNEz4Ac` (_Tably – Product Design_), page `01 HQ Portal + Relay` (`3:2`), covering:

- **`107:2290` — `Notifications popover`** (anchored under the notifications bell)
- **`107:1935` — `Top bar / Dashboard tools`** (the updated HQ header bar)
- **`107:1911` — `HQ / Dashboard – Notifications open`** (full-screen context enclosing both)

- **Source URL:** https://www.figma.com/design/E8teO7Pse50ZCuUvNEz4Ac/Tably-%E2%80%93-Product-Design?node-id=107-2290
- **Downloaded:** 2026-12-30

## Downloaded Assets

Stored in [`docs/design/14 update design/`](./design/14%20update%20design/):

| File                                                                                                 | Description                                                            | Dimensions / Format                          |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------- |
| [`top-bar-dashboard-tools.png`](./design/14%20update%20design/top-bar-dashboard-tools.png)           | `Top bar / Dashboard tools` (`107:1935`) with Notifications active     | `1184 × 64` PNG                              |
| [`notifications-popover.png`](./design/14%20update%20design/notifications-popover.png)               | Isolated render of `Notifications popover` (`107:2290`)                | `440 × 442` PNG (`384 × 386` frame + shadow) |
| [`dashboard-notifications-open.png`](./design/14%20update%20design/dashboard-notifications-open.png) | Full screen context `HQ / Dashboard – Notifications open` (`107:1911`) | `1440 × 1080` PNG                            |
| [`icons/topbar-sidebar-toggle.svg`](./design/14%20update%20design/icons/topbar-sidebar-toggle.svg)   | Sidebar toggle icon (`107:1938`)                                       | `18 × 18` SVG                                |
| [`icons/topbar-search.svg`](./design/14%20update%20design/icons/topbar-search.svg)                   | `Icon/search` (`107:1944`)                                             | `16 × 16` SVG                                |
| [`icons/topbar-calendar.svg`](./design/14%20update%20design/icons/topbar-calendar.svg)               | `Icon/calendar` (`107:1949`)                                           | `16 × 16` SVG                                |
| [`icons/topbar-cloud.svg`](./design/14%20update%20design/icons/topbar-cloud.svg)                     | `Icon/cloud` (`107:1952`)                                              | `14 × 14` SVG                                |
| [`icons/topbar-fullscreen.svg`](./design/14%20update%20design/icons/topbar-fullscreen.svg)           | Full screen icon (`107:1957`)                                          | `18 × 18` SVG                                |
| [`icons/topbar-messages.svg`](./design/14%20update%20design/icons/topbar-messages.svg)               | `Icon/mail` + unread indicator (`107:1959`)                            | `36 × 36` SVG                                |
| [`icons/topbar-notifications.svg`](./design/14%20update%20design/icons/topbar-notifications.svg)     | `Icon/bell` + unread indicator (`107:1962`, active state)              | `36 × 36` SVG                                |
| [`icons/topbar-settings.svg`](./design/14%20update%20design/icons/topbar-settings.svg)               | `Icon / Settings` sliders (`107:1966`)                                 | `18 × 18` SVG                                |
| [`icons/receipt.svg`](./design/14%20update%20design/icons/receipt.svg)                               | `Icon/receipt` (`107:2436`)                                            | `18 × 18` SVG                                |
| [`icons/calendar.svg`](./design/14%20update%20design/icons/calendar.svg)                             | `Icon/calendar` (`107:2440`)                                           | `18 × 18` SVG                                |
| [`icons/alert-triangle.svg`](./design/14%20update%20design/icons/alert-triangle.svg)                 | `Icon/alert-triangle` (`107:2445`)                                     | `18 × 18` SVG                                |
| [`icons/credit-card.svg`](./design/14%20update%20design/icons/credit-card.svg)                       | `Icon/credit-card` (`107:2449`)                                        | `18 × 18` SVG                                |
| [`icons/arrow-right.svg`](./design/14%20update%20design/icons/arrow-right.svg)                       | `Icon/arrow-right` (`107:2323`)                                        | `16 × 16` SVG                                |

---

## Top Bar (`107:1935` — `Top bar / Dashboard tools`)

### Container

- **Size:** `1184 × 64` px (to the right of the `256px` sidebar), `24px` horizontal padding, `8px` (`--space/2`) gap between items, vertically centered.
- **Surface & Border:** `var(--topbar/surface, #ffffff)`, bottom border `1px solid var(--topbar/border, #e2e8f0)`.

### Left Group (`107:1936`, flex-1)

1. **Toggle sidebar (`107:1937`):** `36 × 36` px button, `1px solid var(--topbar/border, #e2e8f0)`, `8px` radius, `18 × 18` menu/hamburger icon. Prototype interaction `86:2299`: `ON_CLICK -> CONDITIONAL` (collapses/expands sidebar to the `72px` icon rail `Sidebar rail · left`).
2. **Page title (`107:1940`):** `12px` gap from toggle button.
   - Section label (`107:1941`): `"Operations"`, Inter Regular, `12px`, `var(--topbar/secondary-text, #64748b)`.
   - Page title (`107:1942`): `"Dashboard"`, Inter SemiBold (`600`), `18px`, `var(--topbar/text, #0f172a)`.

### Right Controls (left to right, `8px` gap)

1. **Command Search (`107:1943`):** `288 × 36` px, `bg var(--topbar/background, #f8fafc)`, `1px solid var(--topbar/border, #e2e8f0)`, `8px` radius, `12px` horizontal padding, `8px` gap:
   - `16 × 16` `Icon/search`
   - Placeholder `"Search orders, items, guests"` (Inter Regular, `13px`, `var(--topbar/secondary-text, #64748b)`)
   - Shortcut pill `"⌘K"` (`bg var(--topbar/muted-surface, #f1f5f9)`, `px: 6px`, `py: 2px`, `4px` radius, Inter Medium `11px`)
2. **Dashboard Date (`107:1948`):** `109 × 36` px, `1px solid var(--topbar/border, #e2e8f0)`, `8px` radius, `8px` horizontal padding, `8px` gap:
   - `16 × 16` `Icon/calendar` + `"Thu, 17 Dec"` (Inter Regular, `12px` / `16px`, `var(--topbar/text, #0f172a)`)
3. **Sync Status Pill (`107:1951`):** `159 × 27` px, `bg var(--palette/success-tint, #dcfce7)`, `999px` radius, `12px` horizontal / `6px` vertical padding, `6px` gap:
   - `14 × 14` `Icon/cloud` + `"All locations synced"` (Inter Medium, `12px`, `var(--palette/success, #15803d)`)
4. **Language (`107:1954`):** `36 × 36` px bordered button (`8px` radius), `"EN"` (Inter Regular, `12px` / `16px`, `var(--topbar/text, #0f172a)`).
5. **Full Screen (`107:1956`):** `36 × 36` px bordered button (`8px` radius), `18 × 18` expand/fullscreen icon.
6. **Messages (`107:1959`):** `36 × 36` px bordered button (`8px` radius), `18 × 18` `Icon/mail` + `8 × 8` unread indicator dot at `(23, 6)`.
   - Prototype interaction `86:2297`: `ON_CLICK -> NAVIGATE_TO 82:3121` (`HQ / Dashboard – Messages open`).
7. **Notifications (`107:1962`):** `36 × 36` px bordered button (`8px` radius), `18 × 18` `Icon/bell` + `8 × 8` unread indicator dot at `(23, 6)`.
   - Active state (shown in `107:1911`): accent-tinted background (`#ccfbf1`) and `#0f766e` border.
   - Prototype interaction `107:2452`: `ON_CLICK -> NAVIGATE_TO 7:336` (`HQ / Dashboard` — toggles popover closed).
8. **Template Customizer (`107:1965`):** `36 × 36` px bordered button (`8px` radius), `18 × 18` `Icon / Settings` (sliders).
   - Prototype interaction `86:2295`: `ON_CLICK -> NAVIGATE_TO 82:3352` (`HQ / Dashboard – Template customizer open`).
9. **Account Avatar (`107:1967`):** `32 × 32` px circle (`999px` radius), `bg var(--palette/accent, #0f766e)`, `"AM"` (Inter SemiBold, `12px`, `var(--palette/on-accent, #ffffff)`).

### Diff vs. Current Implementation (`apps/hq/app/routes/app-layout.tsx`)

Currently, `apps/hq/app/routes/app-layout.tsx` renders only:

- Mobile-only sidebar sheet button (`lg:hidden`)
- Section + page title
- `SyncPill`, `ThemeToggle`, and `Avatar`

New / changed items in the updated Figma top bar:

- Desktop + mobile sidebar collapse toggle (`Toggle sidebar`)
- Global search bar (`Search orders, items, guests` + `⌘K`)
- Dashboard date selector pill (`Thu, 17 Dec`)
- Language selector (`EN`) and Full screen toggle
- Messages button (`Icon/mail` + unread dot) and Notifications bell (`Icon/bell` + unread dot + popover)
- Template customizer button (`Icon / Settings`, replacing or expanding `ThemeToggle`)

---

## Notifications Popover (`107:2290`)

### Placement & Container

- **Position in `HQ / Dashboard – Notifications open` (`107:1911`):** `x: 948`, `y: 72` (anchored beneath the notifications bell button in the `64px` top bar).
- **Size:** `384 × 386` px.
- **Surface & Border:** `var(--palette/surface, #ffffff)`, `1px solid var(--palette/border, #e2e8f0)`.
- **Radius:** `var(--radius/large-px, 12px)`.
- **Elevation:** `0px 10px 28px 0px #0f172924`.

### Header (`107:2291`)

- **Size & Spacing:** `382 × 58` px, `16px` padding (`--space/4`), `12px` gap (`--space/3`), space-between alignment.
- **Title (`107:2292`):** `"Notifications"` — Inter SemiBold (`600`), `18px` / `26px` line-height, `var(--palette/text, #0f172a)`.
- **Unread Count Badge (`107:2293`):** `"4 new"` — `8px` horizontal / `4px` vertical padding, `100px` radius, background `var(--palette/accent-tint, #ccfbf1)`, Inter Regular (`400`), `12px` / `16px` line-height, color `var(--palette/accent, #0f766e)`.
- **Divider (`107:2295`):** `1px` height, `var(--palette/border, #e2e8f0)`.

### Notification Rows (`382 × 68` px each)

- **Layout:** `16px` horizontal / `12px` vertical padding, `12px` gap.
- **Icon Badge:** `36 × 36` px circle (`100px` radius) with `18 × 18` centered Lucide-style icon.
- **Text Stack:** `4px` vertical gap (`--space/1`).
  - Title: Inter Medium (`500`), `14px` / `20px` line-height, `var(--palette/text, #0f172a)`.
  - Summary: Inter Regular (`400`), `14px` / `20px` line-height, `var(--palette/secondary-text, #64748b)`.

| Node ID    | Icon                  | Badge Background                       | Title                | Summary                                 |
| ---------- | --------------------- | -------------------------------------- | -------------------- | --------------------------------------- |
| `107:2296` | `Icon/receipt`        | `var(--palette/info-tint, #dbeafe)`    | `New order received` | `Order #ORD-1248 · Table 7 · 2 min ago` |
| `107:2304` | `Icon/calendar`       | `var(--palette/accent-tint, #ccfbf1)`  | `Table reservation`  | `Sarah Collins booked for 6 at 7:30 PM` |
| `107:2312` | `Icon/alert-triangle` | `var(--palette/warning-tint, #fef3c7)` | `Low stock alert`    | `Chicken Breast is below minimum level` |
| `107:2428` | `Icon/credit-card`    | `var(--palette/success-tint, #dcfce7)` | `Payment received`   | `$86.40 paid for order #ORD-1244`       |

### Footer (`107:2321`) & Interaction

- **Divider (`107:2320`):** `1px` height, `var(--palette/border, #e2e8f0)`.
- **Footer Container:** `382 × 52` px, `12px` horizontal / `8px` vertical padding, centered, `4px` gap.
- **Action (`107:2322` + `107:2323`):** `"View all notifications"` (`36px` height, `16px` horizontal padding, `8px` radius, Inter Medium `14px`, `var(--palette/text, #0f172a)`) paired with `16 × 16` `Icon/arrow-right`.
- **Prototype Interaction (`89:2385`):** `ON_CLICK` on `107:2321` navigates to frame `89:2387` (`HQ / Notifications`).

## Related Unfetched Frames on Page `3:2`

During metadata inspection of `01 HQ Portal + Relay` (`3:2`), the following newer top-level frames were also present in Figma alongside `107:1911`:

- `82:3121` — `HQ / Dashboard – Messages open`
- `82:3352` — `HQ / Dashboard – Template customizer open`
- `89:1840` — `HQ / Messages`
- `89:2387` — `HQ / Notifications`
