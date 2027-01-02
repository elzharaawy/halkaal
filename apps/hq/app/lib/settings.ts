import type { PageViewer } from '@tably/domain';

/**
 * Whose parts of Settings > Taxes & currency: the business (its taxes, its name) is for whoever manages all of it, the
 * second currency for whoever may type its rate, also at one location. Somebody gets one of them, or both.
 */
export const settingsParts = (who: PageViewer) => ({
  business: who.permissions.includes('business:manage') && who.locationId === null,
  second: who.permissions.includes('currency:rate'),
});
