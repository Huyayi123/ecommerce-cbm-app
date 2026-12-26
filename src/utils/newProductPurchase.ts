import type { PurchaseRecord } from '../types';
import { effectivePurchaseQuantity } from './purchaseRecords';

export const newProductLogisticsStages = ['已采购', '海川入库', '海运在途'] as const;

export function shippedNewProductParents(records: PurchaseRecord[]) {
  return new Set(records
    .filter((record) => record.logisticsSourceRecordId && (record.status === 'in_transit' || record.status === 'arrived'))
    .map((record) => record.logisticsSourceRecordId));
}

export function newProductLogisticsStatus(record: PurchaseRecord, shippedParents: ReadonlySet<string>) {
  if (shippedParents.has(record.id) || record.status === 'in_transit' || record.status === 'arrived') return '海运在途';
  return record.poolStatus === 'haichuan_warehouse' ? '海川入库' : '已采购';
}

export function newProductPurchaseFields(record: PurchaseRecord) {
  const lines = record.mixedGroups.flatMap((group) => group.lines);
  const matching = lines.filter((line) => line.sku.trim().toLowerCase() === record.sku.trim().toLowerCase());
  const line = matching.length === 1 ? matching[0] : undefined;
  const unresolved = lines.length > 0 && !line;
  return {
    name: line?.productName || record.productName || record.englishName || '—',
    price: unresolved ? '待核对' : `¥${(line?.purchasePrice ?? record.purchasePrice).toFixed(2)}`,
    quantity: unresolved ? '待核对' : line?.quantity ?? effectivePurchaseQuantity(record),
  };
}
