import { schema } from '@tably/db/pg';
import { and, eq } from 'drizzle-orm';
import sharp from 'sharp';
import type { Db } from '../db';
import { menuPhoto, receiptLogo, savePhoto } from '../photos';

const { businesses, menuItems, photos } = schema;

/** A plate or a glass drawn as shapes: no photograph of anybody's food, and no font needed to draw it. */
const plate = (table: string, food: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="${table}"/>` +
  `<circle cx="600" cy="450" r="360" fill="#ffffff"/><circle cx="600" cy="450" r="290" fill="#f1f5f9"/>${food}</svg>`;

const PICTURES: Record<string, string> = {
  'Pizza Margherita': plate(
    '#7c5a3c',
    '<circle cx="600" cy="450" r="260" fill="#d9a45b"/><circle cx="600" cy="450" r="225" fill="#c8402f"/>' +
      '<g fill="#fff6e0"><circle cx="520" cy="380" r="46"/><circle cx="690" cy="400" r="52"/><circle cx="590" cy="560" r="50"/></g>' +
      '<g fill="#2f7d32"><ellipse cx="610" cy="450" rx="44" ry="20"/><ellipse cx="480" cy="500" rx="36" ry="16"/></g>',
  ),
  Burrata: plate(
    '#31544f',
    '<ellipse cx="600" cy="480" rx="230" ry="150" fill="#b83a2a"/><circle cx="600" cy="430" r="130" fill="#fffdf6"/>' +
      '<ellipse cx="640" cy="390" rx="50" ry="22" fill="#2f7d32"/>',
  ),
  Tiramisu: plate(
    '#5b4636',
    '<rect x="420" y="330" width="360" height="240" rx="18" fill="#f3e3c4"/><rect x="420" y="330" width="360" height="70" rx="18" fill="#4a2c1a"/>' +
      '<rect x="420" y="455" width="360" height="40" fill="#8a5a34"/>',
  ),
  Espresso: plate(
    '#8a9ba8',
    '<circle cx="580" cy="450" r="170" fill="#ffffff" stroke="#cbd5e1" stroke-width="14"/><circle cx="580" cy="450" r="135" fill="#3b2314"/>' +
      '<circle cx="580" cy="450" r="112" fill="#a8703c"/>',
  ),
};

const LOGO =
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320"><rect width="640" height="320" fill="#ffffff"/>' +
  '<circle cx="320" cy="160" r="130" fill="none" stroke="#000000" stroke-width="16"/>' +
  '<path d="M260 230V90l120 140V90" fill="none" stroke="#000000" stroke-width="24"/></svg>';

const asUpload = async (svg: string) =>
  (await sharp(Buffer.from(svg)).png().toBuffer()).toString('base64');

/**
 * Pictures for a test copy: a few menu photos and a receipt logo, through the same steps as an upload in HQ. With them
 * every backup from the first night on has pictures to bring back. Leaves a business that has any alone.
 */
export async function seedDemoPhotos(
  db: Db,
  at: { orgId: string; businessId: string },
): Promise<number> {
  return db.transaction(async (tx) => {
    const [any] = await tx
      .select({ id: photos.id })
      .from(photos)
      .where(eq(photos.businessId, at.businessId))
      .limit(1);
    if (any) return 0;
    let made = 0;
    for (const [name, svg] of Object.entries(PICTURES)) {
      const [item] = await tx
        .select({ id: menuItems.id })
        .from(menuItems)
        .where(and(eq(menuItems.businessId, at.businessId), eq(menuItems.name, name)));
      if (!item) continue;
      const photoId = await savePhoto(tx, at, await menuPhoto(await asUpload(svg)));
      await tx.update(menuItems).set({ photoId }).where(eq(menuItems.id, item.id));
      made += 1;
    }
    const receiptLogoId = await savePhoto(tx, at, await receiptLogo(await asUpload(LOGO)));
    await tx.update(businesses).set({ receiptLogoId }).where(eq(businesses.id, at.businessId));
    return made + 1;
  });
}
