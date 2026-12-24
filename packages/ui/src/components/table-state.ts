/** How a table's state looks on the floor, on the tablet and in HQ. */
export const tableStateLook = {
  available: { box: 'border-border bg-surface', swatch: 'border-border' },
  seated: { box: 'border-info bg-info-soft', swatch: 'border-info' },
  ordered: { box: 'border-primary bg-primary-soft', swatch: 'border-primary' },
  bill: { box: 'border-warning bg-warning-soft', swatch: 'border-warning' },
  long: { box: 'border-danger bg-danger-soft', swatch: 'border-danger' },
} as const;
