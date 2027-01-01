import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Put HQ on a location with the sidebar's switch. HQ's "today" and "this month" are the selected location's, so a test
 * with a location of its own in another time zone switches to it before it reads a list of the month.
 */
export async function switchTo(page: Page, location: string) {
  const picker = page.getByRole('combobox', { name: 'Location' });
  await picker.click();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/switch') && r.request().method() === 'POST'),
    page.getByRole('option', { name: location, exact: true }).click(),
  ]);
  await expect(picker).toContainText(location);
}

/** Open a page from the sidebar the way a person does: its module, its group when it has one, then the page. */
export async function openPage(page: Page, module: string, label: string, group?: string) {
  // A group may be named like a module (Reports > Inventory), so each step looks inside the one before.
  let within: Locator = page.getByRole('navigation', { name: 'Main' });
  for (const name of group ? [module, group] : [module]) {
    // The name may be followed by a count while the group is closed.
    const button = within
      .getByRole('button', { name: new RegExp(`^${name}( \\d+ to look at)?$`) })
      .first();
    if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
    within = button.locator('..');
  }
  await within.getByRole('link', { name: label }).first().click();
}

/** HQ's dark look as the Template Customizer keeps it: the person's own choice, not the browser's. */
export const darkLook = (page: Page) => ({
  name: 'tably_look',
  value: encodeURIComponent('mode=dark'),
  url: new URL(page.url()).origin,
});
