# Tably launch screens

Clickable mockups of the 14 launch screens, made in the Tably design system. Money is in US dollars with tax added on top of menu prices.

## Contents

- `screens/` one PNG per screen at 2x
- `source/` the HTML for each screen (`*.dc.html`) and `canvas.json`, the board layout. Open any `.dc.html` file in a browser; links between screens work. `Main.dc.html` is the PIN login and the start of the terminal flow.
- `tokens.json` colors (light and dark), type, spacing, radius, sizes
- `tokens.css` the same colors as CSS variables (`[data-theme="dark"]` for dark)

## Screens

| PNG | Source | Size |
|---|---|---|
| terminal-01-pin-login | Main.dc.html | 1194×834 |
| terminal-02-floor-plan | Floor.dc.html | 1194×834 |
| terminal-03-order | Order.dc.html | 1194×834 |
| terminal-04-modifier-picker | Modifier.dc.html | 1194×834 |
| terminal-05-split-bill | Split.dc.html | 1194×834 |
| terminal-06-payment | Payment.dc.html | 1194×834 |
| terminal-07-manager-override | Override.dc.html | 1194×834 |
| terminal-08-close-shift | Shift.dc.html | 1194×834 |
| kitchen-display | Kitchen.dc.html | 1920×1080, dark |
| relay-console-overview | Relay.dc.html | 1280×800 |
| hq-devices | Devices.dc.html | 1440×900 |
| hq-relay-pairing | Pairing.dc.html | 1440×900 |
| hq-settings-taxes-currency | Taxes.dc.html | 1440×900 |
| hq-settings-roles-permissions | Roles.dc.html | 1440×1000 |

The design system and the other HQ Portal screens are in the Figma file: https://www.figma.com/design/E8teO7Pse50ZCuUvNEz4Ac

Not designed yet: CRM, HR, the full Relay console and the Storefront.
