import type { Locator, Page } from '@playwright/test';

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
