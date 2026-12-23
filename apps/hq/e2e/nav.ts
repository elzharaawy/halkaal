import type { Page } from '@playwright/test';

/** Open a page from the sidebar the way a person does: its module, its group when it has one, then the page. */
export async function openPage(page: Page, module: string, label: string, group?: string) {
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const name of group ? [module, group] : [module]) {
    // The name may be followed by a count while the group is closed.
    const button = nav.getByRole('button', { name: new RegExp(`^${name}( \\d+ to look at)?$`) });
    if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
  }
  await nav.getByRole('link', { name: label }).first().click();
}
