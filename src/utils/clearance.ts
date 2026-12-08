import type { SkuItem } from '../types';
export const CLEARANCE_MARKER = '[清仓不补货]';
export function isClearance(item: Pick<SkuItem, 'notes'>): boolean { return (item.notes ?? '').includes(CLEARANCE_MARKER); }
export function clearanceNotes(notes: string, enabled: boolean): string {
  const clean = (notes ?? '').split(CLEARANCE_MARKER).join('').trim();
  return enabled ? [clean, CLEARANCE_MARKER].filter(Boolean).join('\n') : clean;
}
export function isClearanceProduct(items: SkuItem[], shop: string | undefined, sku: string): boolean {
  const key = (v: string) => v.trim().replace(/\s+/g, '').toUpperCase();
  return Boolean(shop && items.some(item => key(item.shopName) === key(shop) && key(item.sku) === key(sku) && isClearance(item)));
}
