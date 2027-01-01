/** How a table's state looks on the floor, on the tablet and in HQ. */
export const tableStateLook = {
  available: { box: 'border-border bg-surface', swatch: 'border-border' },
  seated: { box: 'border-info bg-info-soft', swatch: 'border-info' },
  ordered: { box: 'border-primary bg-primary-soft', swatch: 'border-primary' },
  bill: { box: 'border-warning bg-warning-soft', swatch: 'border-warning' },
  long: { box: 'border-danger bg-danger-soft', swatch: 'border-danger' },
} as const;

/**
 * The same on the tablet's floor plan (docs/design/15 kitchen and terminal): a table that is free stands out in the colour of
 * the brand, and food that is ready has a state of its own. `text` is the words beside the dot.
 */
export const floorStateLook = {
  available: { box: 'border-primary bg-surface', text: 'text-primary', dot: 'bg-primary' },
  seated: { box: 'border-info bg-info-soft', text: 'text-info', dot: 'bg-info' },
  ordered: { box: 'border-primary bg-primary-soft', text: 'text-primary', dot: 'bg-primary' },
  bill: { box: 'border-warning bg-warning-soft', text: 'text-warning', dot: 'bg-warning' },
  long: { box: 'border-danger bg-danger-soft', text: 'text-danger', dot: 'bg-danger' },
  ready: { box: 'border-success bg-success-soft', text: 'text-success', dot: 'bg-success' },
} as const;
