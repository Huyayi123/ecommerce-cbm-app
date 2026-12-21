import type { Receipt, Allocation } from './provisional';
import { supabase } from '../lib/supabase';
import type {
  AppProfile,
  HaichuanData,
  HaichuanInboundItem,
  HaichuanLoadingBatch,
  HaichuanLoadingItem,
  HaichuanProductDetail,
  HaichuanReceiptEvent,
  HaichuanReceiptType,
  HaichuanWarehouseLot,
  PurchaseRecord,
  SkuItem,
} from '../types';
import { formatErrorMessage } from './errors';
import {
  declaredTotalCartonCount,
  haichuanApprovedLoadingSyncValues,
  haichuanPendingInboundSyncValues,
  haichuanProductDetails,
  haichuanPurchaseTotalQuantity,
} from './haichuan';

function client() {
  if (!supabase) throw new Error('Supabase 尚未配置');
  return supabase;
}

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function productDetailsValue(value: unknown): HaichuanProductDetail[] {
  if (!Array.isArray(value)) return [];
  return value.map((item, index) => {
    const row = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    return {
      id: textValue(row.id) || `detail-${index}`,
      internalCode: textValue(row.internalCode ?? row.internal_code),
      sku: textValue(row.sku),
      productName: textValue(row.productName ?? row.product_name),
      englishName: textValue(row.englishName ?? row.english_name),
      quantity: numberValue(row.quantity),
      unitCbm: numberValue(row.unitCbm ?? row.unit_cbm),
      totalCbm: numberValue(row.totalCbm ?? row.total_cbm),
      isMixed: Boolean(row.isMixed ?? row.is_mixed),
      mixedGroupId: textValue(row.mixedGroupId ?? row.mixed_group_id),
      mixedGroupName: textValue(row.mixedGroupName ?? row.mixed_group_name),
      mixedGroupCartonCount: numberValue(row.mixedGroupCartonCount ?? row.mixed_group_carton_count),
    };
  });
}

export function mapInbound(row: Record<string, unknown>): HaichuanInboundItem {
  return {
    id: textValue(row.id),
    purchaseRecordId: textValue(row.purchase_record_id),
    logisticsUserId: textValue(row.logistics_user_id),
    logisticsEmail: textValue(row.logistics_email),
    internalCode: textValue(row.internal_code),
    manufacturerName: textValue(row.manufacturer_name),
    sku: textValue(row.sku),
    productName: textValue(row.product_name),
    englishName: textValue(row.english_name),
    imageUrl: textValue(row.image_url),
    shopName: textValue(row.shop_name),
    buyerName: textValue(row.buyer_name),
    purchaseTotalQuantity: numberValue(row.purchase_total_quantity),
    declaredCartonCount: numberValue(row.declared_carton_count),
    declaredUnitsPerCarton: numberValue(row.declared_units_per_carton),
    declaredTailQuantity: numberValue(row.declared_tail_quantity),
    declaredTotalCartonCount: numberValue(row.declared_total_carton_count),
    actualReceivedCartonCount: numberValue(row.actual_received_carton_count),
    receiptCompletionType: textValue(row.receipt_completion_type) as HaichuanInboundItem['receiptCompletionType'],
    purchaseNote: textValue(row.purchase_note),
    unitCbm: numberValue(row.unit_cbm),
    declaredTotalCbm: numberValue(row.declared_total_cbm),
    productDetails: productDetailsValue(row.product_details),
    hasPackingVariance: Boolean(row.has_packing_variance),
    status: row.status === 'received' ? 'received' : 'pending_receipt',
    receivedBy: textValue(row.received_by),
    receivedAt: textValue(row.received_at),
    completedBy: textValue(row.completed_by),
    completedAt: textValue(row.completed_at),
    createdAt: textValue(row.created_at),
    updatedAt: textValue(row.updated_at),
  };
}

function mapWarehouseLot(row: Record<string, unknown>): HaichuanWarehouseLot {
  const rawStatus = textValue(row.status);
  const status: HaichuanWarehouseLot['status'] = rawStatus === 'partially_reserved' || rawStatus === 'fully_reserved' || rawStatus === 'depleted'
    ? rawStatus
    : 'available';
  return {
    id: textValue(row.id), inboundItemId: textValue(row.inbound_item_id), purchaseRecordId: textValue(row.purchase_record_id),
    logisticsUserId: textValue(row.logistics_user_id), logisticsEmail: textValue(row.logistics_email),
    internalCode: textValue(row.internal_code), manufacturerName: textValue(row.manufacturer_name), sku: textValue(row.sku),
    productName: textValue(row.product_name), englishName: textValue(row.english_name), imageUrl: textValue(row.image_url),
    shopName: textValue(row.shop_name), buyerName: textValue(row.buyer_name),
    declaredCartonCount: numberValue(row.declared_carton_count), declaredUnitsPerCarton: numberValue(row.declared_units_per_carton),
    declaredTailQuantity: numberValue(row.declared_tail_quantity), initialCartonCount: numberValue(row.initial_carton_count),
    remainingCartonCount: numberValue(row.remaining_carton_count), reservedCartonCount: numberValue(row.reserved_carton_count),
    initialProductQuantity: numberValue(row.initial_product_quantity), remainingProductQuantity: numberValue(row.remaining_product_quantity),
    initialCbm: numberValue(row.initial_cbm), remainingCbm: numberValue(row.remaining_cbm), unitCbm: numberValue(row.unit_cbm),
    productDetails: productDetailsValue(row.product_details),
    hasPackingVariance: Boolean(row.has_packing_variance), status, version: numberValue(row.version),
    purchaseNote: textValue(row.purchase_note), latestLogisticsNote: textValue(row.latest_logistics_note),
    createdAt: textValue(row.created_at), updatedAt: textValue(row.updated_at),
  };
}

function mapLoadingItem(row: Record<string, unknown>): HaichuanLoadingItem {
  return {
    id: textValue(row.id), batchId: textValue(row.batch_id), warehouseLotId: textValue(row.warehouse_lot_id),
    purchaseRecordId: textValue(row.purchase_record_id), internalCode: textValue(row.internal_code), sku: textValue(row.sku),
    productName: textValue(row.product_name), requestedCartonCount: numberValue(row.requested_carton_count),
    suggestedProductQuantity: numberValue(row.suggested_product_quantity), suggestedCbm: numberValue(row.suggested_cbm),
    isEstimated: Boolean(row.is_estimated),
    approvedCartonCount: row.approved_carton_count == null ? null : numberValue(row.approved_carton_count),
    approvedProductQuantity: row.approved_product_quantity == null ? null : numberValue(row.approved_product_quantity),
    approvedCbm: row.approved_cbm == null ? null : numberValue(row.approved_cbm),
    productDetails: productDetailsValue(row.product_details),
    warehouseVersion: numberValue(row.warehouse_version), note: textValue(row.note),
    createdAt: textValue(row.created_at), updatedAt: textValue(row.updated_at),
  };
}

function mapLoadingBatch(row: Record<string, unknown>, items: HaichuanLoadingItem[]): HaichuanLoadingBatch {
  const rawStatus = textValue(row.status);
  const status: HaichuanLoadingBatch['status'] = rawStatus === 'submitted' || rawStatus === 'approved' || rawStatus === 'rejected'
    ? rawStatus
    : 'draft';
  return {
    id: textValue(row.id), containerDate: textValue(row.container_date), logisticsUserId: textValue(row.logistics_user_id),
    logisticsEmail: textValue(row.logistics_email), status, createdBy: textValue(row.created_by), createdAt: textValue(row.created_at),
    submittedAt: textValue(row.submitted_at), reviewedBy: textValue(row.reviewed_by), reviewedAt: textValue(row.reviewed_at),
    note: textValue(row.note), rejectionReason: textValue(row.rejection_reason),
    items: status === 'rejected' && Array.isArray(row.rejected_items) && row.rejected_items.length > 0 ? row.rejected_items.map(mapLoadingItem) : items,
  };
}

async function readAllHaichuanRows(makePage: (from: number, to: number) => PromiseLike<{ data: Record<string, unknown>[] | null; error: unknown }>): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  const pageSize = 500;
  for (;;) {
    const { data, error } = await makePage(rows.length, rows.length + pageSize - 1);
    if (error) throw new Error(formatErrorMessage(error));
    const page = data ?? [];
    rows.push(...page);
    if (page.length === 0) return rows;
  }
}

export async function fetchHaichuanData(): Promise<HaichuanData> {
  const db = client();
  const [receiptRows, allocationRows, inboundRows, lotRows, batchRows] = await Promise.all([
    readAllHaichuanRows((from,to) => db.from('hc_receipts').select('*').order('created_at',{ascending:false}).order('id').range(from,to)),
    readAllHaichuanRows((from,to) => db.from('hc_allocations').select('*').order('id').range(from,to)),
    readAllHaichuanRows((from, to) => db.from('haichuan_inbound_items').select('*').order('created_at', { ascending: false }).order('id').range(from, to)),
    readAllHaichuanRows((from, to) => db.from('haichuan_warehouse_lots').select('*').order('created_at', { ascending: false }).order('id').range(from, to)),
    readAllHaichuanRows((from, to) => db.from('haichuan_loading_batches').select('*').order('container_date', { ascending: false }).order('created_at', { ascending: false }).order('id').range(from, to)),
  ]);
  const batchIds = batchRows.map((row) => textValue(row.id)).filter(Boolean);
  const itemRows: Record<string, unknown>[] = [];
  for (let offset = 0; offset < batchIds.length; offset += 50) {
    const ids = batchIds.slice(offset, offset + 50);
    itemRows.push(...await readAllHaichuanRows((from, to) => db.from('haichuan_loading_items').select('*').in('batch_id', ids).order('created_at').order('id').range(from, to)));
  }
  const itemsByBatch = new Map<string, HaichuanLoadingItem[]>();
  for (const row of itemRows) {
    const item = mapLoadingItem(row);
    itemsByBatch.set(item.batchId, [...(itemsByBatch.get(item.batchId) ?? []), item]);
  }
  const receipts = receiptRows as Receipt[];
  const allocations = allocationRows as Allocation[];
  const receiptById = new Map(receipts.map(r => [r.id,r]));
  const batches = batchRows.map(row => mapLoadingBatch(row, itemsByBatch.get(textValue(row.id)) ?? []));
  const byId = new Map(batches.map(b => [b.id,b]));
  for (const a of allocations) {
    const r = receiptById.get(a.receipt_id);
    const b = byId.get(a.batch_id);
    if (!b || !r || (r.claimed_at && b.status !== 'rejected')) continue;
    b.items.push(mapLoadingItem({
      id:a.id, batch_id:b.id, warehouse_lot_id:r.id, sku:r.barcode,
      product_name:'暂收 · 待认领', requested_carton_count:a.requested,
      approved_carton_count:a.approved, note:a.note || r.note, created_at:r.created_at,
    }));
  }
  const temporaryLots = receipts.filter(r => !r.claimed_at && r.remaining > 0).map(r => mapWarehouseLot({
    id:r.id, sku:r.barcode, product_name:'暂收 · 待认领 ' + new Date(r.created_at).toLocaleDateString('zh-CN'),
    initial_carton_count:r.cartons, remaining_carton_count:r.remaining, reserved_carton_count:r.reserved,
    status:r.reserved ? 'fully_reserved' : 'available', latest_logistics_note:r.note, created_at:r.created_at,
  }));
  return {
    receipts, allocations,
    inboundItems: inboundRows.map(mapInbound),
    warehouseLots: [...lotRows.map(mapWarehouseLot), ...temporaryLots],
    loadingBatches: batches,
  };
}

export async function autoClaimReceipts() {
  const { error } = await client().rpc('hc_auto_claim');
  if (error) throw new Error(formatErrorMessage(error));
}

export async function createHaichuanInboundItems(records: PurchaseRecord[], logisticsProfile: AppProfile, skuItems: SkuItem[] = []): Promise<void> {
  if (records.length === 0) return;
  const now = new Date().toISOString();
  const rows = records.map((record) => {
    const productDetails = haichuanProductDetails(record, skuItems);
    const purchaseTotalQuantity = haichuanPurchaseTotalQuantity(record);
    return ({
    id: `hc-inbound-${record.id}`,
    purchase_record_id: record.id,
    logistics_user_id: logisticsProfile.id,
    logistics_email: logisticsProfile.email,
    internal_code: record.internalCode,
    manufacturer_name: record.manufacturerName,
    sku: record.sku,
    product_name: record.productName,
    english_name: record.englishName,
    image_url: record.imageUrl,
    shop_name: record.shopName,
    buyer_name: record.buyerName,
    purchase_total_quantity: purchaseTotalQuantity,
    declared_carton_count: Math.max(0, Math.trunc(Number(record.cartonCount) || 0)),
    declared_units_per_carton: Math.max(0, Number(record.unitsPerCarton) || 0),
    declared_tail_quantity: Math.max(0, Number(record.tailQuantity) || 0),
    declared_total_carton_count: declaredTotalCartonCount(record),
    actual_received_carton_count: null,
    unit_cbm: purchaseTotalQuantity > 0 ? Math.max(0, Number(record.totalCbm) || 0) / purchaseTotalQuantity : 0,
    declared_total_cbm: Math.max(0, Number(record.totalCbm) || 0),
    product_details: productDetails,
    purchase_note: record.note,
    has_packing_variance: false,
    status: 'pending_receipt',
    created_at: now,
    updated_at: now,
    });
  });
  const { error } = await client().from('haichuan_inbound_items').upsert(rows, { onConflict: 'purchase_record_id', ignoreDuplicates: true });
  if (error) throw new Error(formatErrorMessage(error));
  const refreshResults = await Promise.all(rows.map((row) => client().from('haichuan_inbound_items').update({
    purchase_total_quantity: row.purchase_total_quantity,
    declared_total_cbm: row.declared_total_cbm,
    unit_cbm: row.unit_cbm,
    product_details: row.product_details,
    purchase_note: row.purchase_note,
    updated_at: now,
  }).eq('purchase_record_id', row.purchase_record_id).eq('status', 'pending_receipt')));
  const refreshError = refreshResults.find((result) => result.error)?.error;
  if (refreshError) throw new Error(formatErrorMessage(refreshError));
}

export async function deletePendingHaichuanInboundItems(purchaseRecordIds: string[]): Promise<void> {
  if (purchaseRecordIds.length === 0) return;
  for (let offset = 0; offset < purchaseRecordIds.length; offset += 100) {
    const { error } = await client().from('haichuan_inbound_items')
      .delete()
      .in('purchase_record_id', purchaseRecordIds.slice(offset, offset + 100))
      .eq('status', 'pending_receipt');
    if (error) throw new Error(formatErrorMessage(error));
  }
}

export async function syncPendingHaichuanInboundItems(records: PurchaseRecord[]): Promise<void> {
  const haichuanRecords = records.filter((record) => record.loadingType === '海川' && record.poolStatus === 'submitted_to_pool');
  if (haichuanRecords.length === 0) return;
  const now = new Date().toISOString();
  await Promise.all(haichuanRecords.map(async (record) => {
    const values = haichuanPendingInboundSyncValues(record);
    const { data, error } = await client().from('haichuan_inbound_items').update({
      purchase_total_quantity: values.purchaseTotalQuantity,
      declared_total_carton_count: values.declaredTotalCartonCount,
      declared_units_per_carton: values.declaredUnitsPerCarton,
      declared_tail_quantity: values.declaredTailQuantity,
      updated_at: now,
    }).eq('purchase_record_id', record.id).eq('status', 'pending_receipt')
      .select('purchase_record_id, declared_total_carton_count');
    if (error) throw new Error(`采购记录已保存，海川待入库同步失败：${formatErrorMessage(error)}`);
    if (data?.length !== 1 || Number(data[0].declared_total_carton_count) !== values.declaredTotalCartonCount) {
      throw new Error(`采购记录已保存，但【${record.productName || record.sku}】的海川待入库总件数未同步成功。请检查对应待入库记录及账号更新权限。`);
    }
  }));
}

export async function syncApprovedHaichuanLoadingItems(records: PurchaseRecord[]): Promise<void> {
  const haichuanRecords = records.filter((record) => record.loadingType === '海川');
  if (haichuanRecords.length === 0) return;
  const { data: batches, error: batchError } = await client().from('haichuan_loading_batches').select('id').eq('status', 'approved');
  if (batchError) throw new Error(formatErrorMessage(batchError));
  const approvedBatchIds = ((batches ?? []) as Array<{ id: string }>).map((batch) => batch.id).filter(Boolean);
  if (approvedBatchIds.length === 0) return;
  const now = new Date().toISOString();
  const results = await Promise.all(haichuanRecords.map((record) => {
    const values = haichuanApprovedLoadingSyncValues(record);
    return client().from('haichuan_loading_items').update({
      approved_carton_count: values.approvedCartonCount,
      approved_product_quantity: values.approvedProductQuantity,
      updated_at: now,
    }).eq('purchase_record_id', record.id).not('id', 'like', 'claim-%').in('batch_id', approvedBatchIds);
  }));
  const error = results.find((result) => result.error)?.error;
  if (error) throw new Error(formatErrorMessage(error));
}

export async function confirmHaichuanReceipt(input: {
  inboundId: string;
  receivedCartonCount: number;
  receiptType: HaichuanReceiptType;
  logisticsNote: string;
  requestId: string;
}): Promise<void> {
  const { error } = await client().rpc('record_haichuan_receipt', {
    p_inbound_id: input.inboundId,
    p_received_carton_count: input.receivedCartonCount,
    p_receipt_type: input.receiptType,
    p_logistics_note: input.logisticsNote,
    p_request_id: input.requestId,
  });
  if (error) throw new Error(formatErrorMessage(error));
}

export async function fetchHaichuanReceiptEvents(inboundId: string): Promise<HaichuanReceiptEvent[]> {
  const { data, error } = await client().from('haichuan_receipt_events')
    .select('*')
    .eq('inbound_item_id', inboundId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(formatErrorMessage(error));
  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    id: textValue(row.id),
    requestId: textValue(row.request_id),
    inboundItemId: textValue(row.inbound_item_id),
    warehouseLotId: textValue(row.warehouse_lot_id),
    receiptType: row.receipt_type === 'complete' ? 'complete' : 'partial',
    receivedCartonCount: numberValue(row.received_carton_count),
    cumulativeReceivedCartonCount: numberValue(row.cumulative_received_carton_count),
    purchaseNoteSnapshot: textValue(row.purchase_note_snapshot),
    logisticsNote: textValue(row.logistics_note),
    createdBy: textValue(row.created_by),
    createdAt: textValue(row.created_at),
  }));
}

export async function updateHaichuanWarehouseQuantity(lotId: string, newTotal: number): Promise<void> {
  const { error } = await client().rpc('update_haichuan_warehouse_quantity', {
    p_lot_id: lotId,
    p_new_total: newTotal,
  });
  if (error) throw new Error(formatErrorMessage(error));
}

export async function deleteHaichuanWarehouseLot(lotId: string): Promise<void> {
  const { error } = await client().rpc('delete_haichuan_warehouse_lot', { p_lot_id: lotId });
  if (error) throw new Error(formatErrorMessage(error));
}

export async function submitHaichuanLoadingBatch(input: {
  id: string;
  containerDate: string;
  note: string;
  items: Array<{ warehouseLotId: string; requestedCartonCount: number; note?: string }>;
}): Promise<void> {
  const { error } = await client().rpc('hc_submit', {
    p_batch_id: input.id,
    p_container_date: input.containerDate,
    p_note: input.note,
    p_items: input.items,
  });
  if (error) throw new Error(formatErrorMessage(error));
}

export async function reviewHaichuanLoadingBatch(input: {
  batchId: string;
  containerDate: string;
  note: string;
  approve: boolean;
  rejectionReason?: string;
  items: Array<{
    id: string;
    approvedCartonCount: number;
    approvedProductQuantity: number;
    approvedCbm: number;
    note?: string;
  }>;
}): Promise<void> {
  const { error } = await client().rpc('hc_review', {
    p_batch_id: input.batchId,
    p_container_date: input.containerDate,
    p_note: input.note,
    p_items: input.items,
    p_approve: input.approve,
    p_rejection_reason: input.rejectionReason ?? '',
  });
  if (error) throw new Error(formatErrorMessage(error));
}
