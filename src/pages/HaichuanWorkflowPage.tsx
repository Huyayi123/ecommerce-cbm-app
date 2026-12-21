import './review-check.css';
import { reviewIssue } from '../utils/reviewIssue';
import { TemporaryReceipt } from './TemporaryReceipt';
import { ClaimPanel } from './ClaimPanel';
import { temporary } from '../utils/provisional';
import { autoClaimReceipts } from '../utils/haichuanStorage';
import { BarcodeScanControl } from '../components/BarcodeScanControl';
import { filterByBarcodeSku, normalizeBarcodeSku } from '../utils/barcodeMatching';
import { RefreshAllAlibabaLogistics } from '../components/RefreshAllAlibabaLogistics';
import { PurchaseLogisticsBadge } from '../components/PurchaseLogisticsBadge';
import { alibabaLogisticsEnabled, useAlibabaLogistics } from '../utils/alibabaLogistics';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppProfile, HaichuanData, HaichuanLoadingBatch, HaichuanLoadingItem, HaichuanProductDetail, HaichuanReceiptEvent, HaichuanReceiptType, HaichuanWarehouseLot } from '../types';
import { formatErrorMessage } from '../utils/errors';
import { exportHaichuanTable } from '../utils/exporters';
import { planHaichuanLoading, calculateHaichuanLoadingSuggestion, previewHaichuanWarehouseQuantity, selectableHaichuanWarehouseLots, toggleAllHaichuanWarehouseLots } from '../utils/haichuan';
import { fetchHaichuanReceiptEvents } from '../utils/haichuanStorage';
import { purchaseColumnLabels as labels } from '../utils/purchaseColumns';

type LoadingSelection = Record<string, number>;
type ReviewDraft = Record<string, { cartons: number; quantity: number; cbm: number; note: string }>;

type Props = {
  profile: AppProfile;
  profiles: AppProfile[];
  data: HaichuanData;
  onRefresh: () => Promise<void>;
  onConfirmReceipt: (input: { inboundId: string; receivedCartonCount: number; receiptType: HaichuanReceiptType; logisticsNote: string; requestId: string }) => Promise<void>;
  onSubmitBatch: (input: {
    id: string;
    containerDate: string;
    note: string;
    items: Array<{ warehouseLotId: string; requestedCartonCount: number; note?: string }>;
  }) => Promise<void>;
  onReviewBatch: (input: {
    batchId: string;
    containerDate: string;
    note: string;
    approve: boolean;
    rejectionReason?: string;
    items: Array<{ id: string; approvedCartonCount: number; approvedProductQuantity: number; approvedCbm: number; note?: string }>;
  }) => Promise<void>;
  onUpdateWarehouseQuantity: (lotId: string, newTotal: number) => Promise<void>;
  onDeleteWarehouseLot: (lotId: string) => Promise<void>;
  onSaveProfile: (profile: AppProfile) => Promise<void>;
};

function valueText(value: number, digits = 4): string {
  return Number.isFinite(value) ? Number(value.toFixed(digits)).toString() : '0';
}

function includesSearch(values: string[], search: string): boolean {
  const keyword = search.trim().toLowerCase();
  return !keyword || values.some((value) => value.toLowerCase().includes(keyword));
}

function loadingStatusLabel(status: HaichuanLoadingBatch['status']): string {
  if (status === 'submitted') return '审核中';
  if (status === 'approved') return '已装柜';
  if (status === 'rejected') return '已退回';
  return '编辑中';
}

function warehouseStatusLabel(lot: HaichuanWarehouseLot): string {
  if (lot.status === 'depleted') return '已装完';
  if (lot.status === 'fully_reserved') return '全部审核中';
  if (lot.status === 'partially_reserved') return '部分审核中';
  return '可装柜';
}

function mainProductDetail(details: HaichuanProductDetail[]): HaichuanProductDetail | undefined {
  return details.find((detail) => !detail.isMixed) ?? details[0];
}

function mixedProductDetails(details: HaichuanProductDetail[]): HaichuanProductDetail[] {
  return details.filter((detail) => detail.isMixed);
}

function productCells(detail: HaichuanProductDetail | undefined, fallback: { productName: string; englishName?: string; internalCode: string; sku: string }, issue?: string) {
  const productName = detail?.productName || fallback.productName || '-';
  const englishName = detail?.englishName || fallback.englishName || '-';
  const internalCode = detail?.internalCode || fallback.internalCode || '-';
  const sku = detail?.sku || fallback.sku || '-';
  return <>
    <td className="haichuan-pin haichuan-pin-product"><span className="cell-ellipsis" title={productName}>{productName}</span>{issue && <strong className="review-reason">{issue}</strong>}</td>
    <td className="haichuan-pin haichuan-pin-english"><span className="cell-ellipsis" title={englishName}>{englishName}</span></td>
    <td className="haichuan-pin haichuan-pin-code"><span className="cell-ellipsis" title={internalCode}>{internalCode}</span></td>
    <td className="haichuan-pin haichuan-pin-sku"><span className="cell-ellipsis" title={sku}>{sku}</span></td>
  </>;
}

function mixedNote(detail: HaichuanProductDetail): string {
  const group = detail.mixedGroupName || '混装组';
  const cartons = detail.mixedGroupCartonCount > 0 ? ` ${detail.mixedGroupCartonCount}件` : '';
  return `${group}${cartons} · 混装子行`;
}

function productExportValues(detail: HaichuanProductDetail | undefined, fallback: { productName: string; englishName?: string; internalCode: string; sku: string }) {
  return {
    产品名称: detail?.productName || fallback.productName || '-',
    英文名称: detail?.englishName || fallback.englishName || '-',
    内部编号: detail?.internalCode || fallback.internalCode || '-',
    SKU: detail?.sku || fallback.sku || '-',
  };
}

function batchTime(value: string) {
  return value ? new Date(value).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai', hour12:false}) : '未记录';
}

export function HaichuanWorkflowPage({
  profile,
  profiles,
  data,
  onRefresh,
  onConfirmReceipt,
  onSubmitBatch,
  onReviewBatch,
  onUpdateWarehouseQuantity,
  onDeleteWarehouseLot,
  onSaveProfile,
}: Props) {
  const logistics = useAlibabaLogistics(profile);
  const inboundLogistics = (recordId: string) => <PurchaseLogisticsBadge buyer="" link={logistics.links[recordId]} summary={logistics.summaries[recordId]} approvedAccount={logistics.access[recordId]?.account_code} unavailable={Boolean(logistics.error)} loading={logistics.loading} />;
  const isLogistics = profile.role === 'logistics';
  const [tab, setTab] = useState(new URLSearchParams(location.search).has('hcPhoto') ? 'claims' : isLogistics ? 'scan' : 'warehouse');
  const [search, setSearch] = useState('');
  const [message, setMessage] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [receiptDrafts, setReceiptDrafts] = useState<Record<string, number>>({});
  const [receiptNotes, setReceiptNotes] = useState<Record<string, string>>({});
  const [historyItemId, setHistoryItemId] = useState('');
  const [receiptHistory, setReceiptHistory] = useState<HaichuanReceiptEvent[]>([]);
  const [selectedLots, setSelectedLots] = useState<LoadingSelection>({});
  const [containerDate, setContainerDate] = useState('');
  const [batchNote, setBatchNote] = useState('');
  const [activeBatchId, setActiveBatchId] = useState('');
  const [reviewDate, setReviewDate] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const reviewCheck = useRef<HTMLDivElement>(null);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [reviewDrafts, setReviewDrafts] = useState<ReviewDraft>({});
  const [quantityLot, setQuantityLot] = useState<HaichuanWarehouseLot | null>(null);
  const [quantityDraft, setQuantityDraft] = useState('');
  const [deleteLot, setDeleteLot] = useState<HaichuanWarehouseLot | null>(null);

  const [scanMode, setScanMode] = useState<'inbound' | 'warehouse'>('inbound');
  const [ambiguous, setAmbiguous] = useState<string[]>([]);
  const [scanSku, setScanSku] = useState('');
  const pendingInbound = useMemo(() => data.inboundItems.filter((item) => item.status === 'pending_receipt' && includesSearch([
    item.sku, item.productName, item.englishName, item.internalCode, item.purchaseNote,
    ...item.productDetails.flatMap((detail) => [detail.sku, detail.productName, detail.englishName, detail.internalCode]),
  ], search)), [data.inboundItems, search]);
  const scannedInbound = filterByBarcodeSku(data.inboundItems.filter(i => i.status === 'pending_receipt'), scanSku);
  const receipts = data.receipts ?? [];
  const openReceipts = receipts.filter(r => !r.claimed_at);
  const fallbackCode = tab === 'inbound' && pendingInbound.length === 0
    ? normalizeBarcodeSku(search)
    : tab === 'scan' && scanMode === 'inbound' && !scannedInbound.length ? scanSku : '';
  const [verifiedSearch, setVerifiedSearch] = useState('');
  useEffect(() => {
    if (tab !== 'inbound' || !fallbackCode) {
      setVerifiedSearch('');
      return;
    }
    const timer = window.setTimeout(() => setVerifiedSearch(fallbackCode), 300);
    return () => window.clearTimeout(timer);
  }, [tab, fallbackCode]);
  const sameCode = receipts.filter(r => r.barcode === fallbackCode);
  const unresolved = (item: HaichuanData['inboundItems'][number]) => openReceipts.some(r =>
    r.inbound_id === item.id || filterByBarcodeSku([item], r.barcode).length > 0);
  async function refreshClaims() {
    if (!isLogistics) {
      try { await autoClaimReceipts(); }
      catch (e) { setMessage('自动匹配失败，请人工核对。' + formatErrorMessage(e)); }
    }
    await onRefresh();
  }
  const visibleLots = useMemo(() => data.warehouseLots.filter((lot) => lot.remainingCartonCount > 0 && includesSearch([
    lot.sku, lot.productName, lot.englishName, lot.internalCode,
    ...lot.productDetails.flatMap((detail) => [detail.sku, detail.productName, detail.englishName, detail.internalCode]),
  ], search)), [data.warehouseLots, search]);
  const availableWarehouseLots = useMemo(() => data.warehouseLots.filter(lot => lot.remainingCartonCount > 0), [data.warehouseLots]);
  const scannedLots = filterByBarcodeSku(availableWarehouseLots, scanSku);
  const selectableScannedLots = selectableHaichuanWarehouseLots(scannedLots);
  const allScannedLotsSelected = selectableScannedLots.length > 0 && selectableScannedLots.every((lot) => selectedLots[lot.id] !== undefined);
  const submittedBatches = useMemo(() => data.loadingBatches.filter((batch) => batch.status === 'submitted'), [data.loadingBatches]);
  const approvedBatches = useMemo(() => data.loadingBatches.filter((batch) => batch.status === 'approved'), [data.loadingBatches]);
  const rejectedBatches = useMemo(() => data.loadingBatches.filter((batch) => batch.status === 'rejected'), [data.loadingBatches]);
  const loadedProducts = useMemo(() => approvedBatches.flatMap((batch) => batch.items.map((item) => ({ batch, item }))), [approvedBatches]);
  const activeBatch = submittedBatches.find((batch) => batch.id === activeBatchId) ?? submittedBatches[0] ?? null;
  const selectableVisibleLots = selectableHaichuanWarehouseLots(visibleLots);
  const visibleSelectedCount = selectableVisibleLots.filter(lot => selectedLots[lot.id] !== undefined).length;
  const allVisibleLotsSelected = selectableVisibleLots.length > 0 && visibleSelectedCount === selectableVisibleLots.length;

  useEffect(() => {
    setReceiptDrafts((current) => {
      const next = { ...current };
      for (const item of data.inboundItems) {
        if (next[item.id] === undefined) next[item.id] = Math.max(1, item.declaredTotalCartonCount - item.actualReceivedCartonCount);
      }
      return next;
    });
  }, [data.inboundItems]);

  useEffect(() => {
    if (!activeBatch) return;
    setErrorsOnly(false);
    setActiveBatchId(activeBatch.id);
    setReviewDate(activeBatch.containerDate);
    setReviewNote(activeBatch.note);
    setReviewDrafts(Object.fromEntries(activeBatch.items.map((item) => [item.id, {
      cartons: item.approvedCartonCount ?? item.requestedCartonCount,
      quantity: item.approvedProductQuantity ?? item.suggestedProductQuantity,
      cbm: item.approvedCbm ?? item.suggestedCbm,
      note: item.note,
    }])));
  }, [activeBatch?.id]);

  async function runAction(key: string, action: () => Promise<void>, successMessage: string): Promise<boolean> {
    if (busyKey) return false;
    setBusyKey(key);
    setMessage(key.startsWith('review') ? '正在处理审核...' : '正在提交...');
    try {
      await action();
      setMessage(successMessage);
      await onRefresh();
      return true;
    } catch (error) {
      setMessage(`操作失败：${formatErrorMessage(error)}`);
      return false;
    } finally {
      setBusyKey('');
    }
  }

  async function confirmReceipt(itemId: string, receiptType: HaichuanReceiptType) {
    const inbound = data.inboundItems.find(i => i.id === itemId);
    if (inbound && unresolved(inbound)) {
      setMessage('该商品有未认领暂收记录，请先由我方核对认领，避免重复入仓。');
      return;
    }
    const value = Math.trunc(Number(receiptDrafts[itemId]) || 0);
    if (value <= 0) {
      setMessage('本次入库件数必须大于 0。');
      return;
    }
    const saved = await runAction(`receipt-${itemId}`, () => onConfirmReceipt({
      inboundId: itemId,
      receivedCartonCount: value,
      receiptType,
      logisticsNote: receiptNotes[itemId] ?? '',
      requestId: crypto.randomUUID(),
    }), receiptType === 'partial' ? '部分入库成功，剩余货物继续待入仓。' : '完成入库成功，记录已进入海川仓库库存。');
    if (saved) {
      setReceiptNotes((current) => ({ ...current, [itemId]: '' }));
      setReceiptDrafts((current) => {
        const next = { ...current };
        delete next[itemId];
        return next;
      });
    }
  }

  async function openReceiptHistory(itemId: string) {
    setBusyKey(`history-${itemId}`);
    try {
      setReceiptHistory(await fetchHaichuanReceiptEvents(itemId));
      setHistoryItemId(itemId);
    } catch (error) {
      setMessage(`入库历史加载失败：${formatErrorMessage(error)}`);
    } finally {
      setBusyKey('');
    }
  }

  function toggleLot(lot: HaichuanWarehouseLot, checked: boolean) {
    setSelectedLots((current) => {
      const next = { ...current };
      if (checked) next[lot.id] = Math.max(0, lot.remainingCartonCount - lot.reservedCartonCount);
      else delete next[lot.id];
      return next;
    });
  }

  function toggleAllVisibleLots() {
    setSelectedLots((current) => toggleAllHaichuanWarehouseLots(current, visibleLots));
  }

  function openQuantityDialog(lot: HaichuanWarehouseLot) {
    setQuantityLot(lot);
    setQuantityDraft(valueText(lot.initialProductQuantity));
  }

  async function saveWarehouseQuantity() {
    if (!quantityLot) return;
    const nextTotal = Number(quantityDraft);
    const preview = previewHaichuanWarehouseQuantity(quantityLot, nextTotal);
    if (!preview.valid) {
      setMessage(`新采购总数量不能小于已装柜数量 ${valueText(preview.consumed)}。`);
      return;
    }
    const saved = await runAction(`quantity-${quantityLot.id}`, () => onUpdateWarehouseQuantity(quantityLot.id, nextTotal), '海川仓库采购总数量已更新。');
    if (saved) setQuantityLot(null);
  }

  async function confirmDeleteWarehouseLot() {
    if (!deleteLot) return;
    const deleted = await runAction(`delete-${deleteLot.id}`, () => onDeleteWarehouseLot(deleteLot.id), '海川仓库记录已删除，采购订单已退回待采购。');
    if (deleted) setDeleteLot(null);
  }

  const handleScan = useCallback((sku: string) => {
    if (busyKey) return;
    setSearch('');
    setScanSku(sku);
    if (scanMode !== 'warehouse') return;
    const matches = selectableHaichuanWarehouseLots(filterByBarcodeSku(availableWarehouseLots, sku));
    if (matches.length !== 1) setAmbiguous(old => [...new Set([...old, sku])]);
    if (matches.length !== 1) {
      setMessage(matches.length ? '同码多批次，请按批次登记剩货。' : '没有匹配的可用库存，本次未登记。');
      return;
    }
    const lot = matches[0];
    const previous = selectedLots[lot.id] ?? 0;
    if (previous >= lot.remainingCartonCount) {
      setMessage('该批次已达可用件数上限，本次未增加。');
      return;
    }
    const count = lot.productDetails.length > 1 ? lot.remainingCartonCount : previous + 1;
    setMessage(lot.sku + ' 已登记剩货 ' + count + ' 件，请核对。');
    setSelectedLots(current => ({ ...current, [lot.id]: count }));
  }, [availableWarehouseLots, busyKey, scanMode, selectedLots]);

  const plan = useMemo(() => planHaichuanLoading(availableWarehouseLots, selectedLots), [availableWarehouseLots, selectedLots]);
  const unknown = plan.rows.reduce((n,row) => n + (temporary(row.lot.id) ? row.requestedCartonCount : 0),0);
  const summary = '全仓可用 ' + plan.total + ' 件 · 剩货 ' + plan.left + ' 件 · 申报装柜 ' + (plan.total - plan.left) + ' 件 / ' + valueText(plan.quantity) + ' 个 / ' + valueText(plan.cbm, 4) + ' CBM' + (unknown ? '（含待认领 ' + unknown + ' 件，产品数量及立方仅计已知货物）' : '');
  const unresolvedCodes = ambiguous;
  const loadingPreview = <>
    {unresolvedCodes.map(code => <div className="inline-error" key={code}>{code} 请核对剩货，未匹配时请先核查库存。
      <button type="button" onClick={() => { setScanSku(code); setScanMode('warehouse'); setTab('scan'); }}>核对批次</button>
      <button type="button" disabled={!filterByBarcodeSku(availableWarehouseLots,code).some(l => selectedLots[l.id])}
        onClick={() => setAmbiguous(old => old.filter(x => x !== code))}>已核对该条码全部剩货</button>
      <button type="button" onClick={() => setAmbiguous(old => old.filter(x => x !== code))}>撤销本次扫码</button>
    </div>)}
    <p className="form-hint">只登记剩货，未登记的可用批次全部装柜。搜索不影响提交范围，冻结批次不参与。</p>
    {plan.error ? <div className="inline-error">{plan.error}<button type="button" onClick={() => setSelectedLots({})}>清空剩货重新登记</button></div> :
      <details><summary>{summary} · 核对明细</summary>
        {plan.rows.map(({lot, left, requestedCartonCount}) => <p key={lot.id}>
          {lot.productName} · {lot.sku} · {lot.id}　剩 {left} 件 / 装 {requestedCartonCount} 件
          {left > 0 && <button type="button" disabled={Boolean(busyKey)} onClick={() => toggleLot(lot, false)}>撤销剩货</button>}
        </p>)}
      </details>}
    <button className="primary" type="button" disabled={Boolean(busyKey || plan.error) || !plan.items.length || !!unresolvedCodes.length} onClick={() => void submitLoading()}>
      {busyKey === 'submit-loading' ? '正在提交...' : plan.left ? '提交装柜审核' : '无剩货，全部装柜'}
    </button>
  </>;

  async function submitLoading() {
    const { items, error } = plan;
    if (error) return setMessage(error);
    if (!containerDate) {
      setMessage('请先填写装柜日期。');
      return;
    }
    if (items.length === 0) {
      setMessage('没有可装柜的货物，请核对剩货和冻结库存。');
      return;
    }
    if (!window.confirm(summary + '\n未登记剩货的可用批次将全部装柜，包含搜索范围外的产品。确认提交我方审核？')) return;
    const saved = await runAction('submit-loading', () => onSubmitBatch({
      id: `hc-load-${crypto.randomUUID()}`,
      containerDate,
      note: batchNote,
      items,
    }), '装柜批次提交成功，已进入我方审核。');
    if (!saved) return;
    setScanSku('');
    setSelectedLots({});
    setAmbiguous([]);
    setBatchNote('');
  }

  const registered = new Map(receipts.filter(r => !r.claimed_at && r.inbound_id && r.reserved > 0)
    .map(r => [r.id, data.inboundItems.find(i => i.id === r.inbound_id)]));
  function orderEstimate(item: HaichuanLoadingItem, cartons: number) {
    const order = temporary(item.id) && registered.get(item.warehouseLotId);
    if (!order || !order.declaredTotalCartonCount) return null;
    return {
      quantity: cartons * order.declaredUnitsPerCarton,
      cbm: Number((order.declaredTotalCbm * cartons / order.declaredTotalCartonCount).toFixed(8)),
    };
  }
  const reviewRows = (activeBatch?.items ?? []).map(item => {
    const draft = reviewDrafts[item.id] ?? {
      cartons: item.requestedCartonCount, quantity: item.suggestedProductQuantity,
      cbm: item.suggestedCbm, note: item.note,
    };
    return { item, draft, estimate: orderEstimate(item, draft.cartons), issue: reviewIssue(draft, temporary(item.id)) };
  });
  const invalidRows = reviewRows.filter(row => row.issue);

  async function reviewBatch(approve: boolean) {
    if (!activeBatch) return;
    if (!approve && !rejectionReason.trim()) {
      setMessage('退回时请填写退回原因。');
      return;
    }
    if (approve && invalidRows.length) {
      setErrorsOnly(true);
      requestAnimationFrame(() => reviewCheck.current?.scrollIntoView({ block: "center" }));
      return;
    }
    const items = reviewRows.map(({ item, draft }) => {
      return {
        id: item.id,
        approvedCartonCount: Number(draft.cartons) || 0,
        approvedProductQuantity: Number(draft.quantity) || 0,
        approvedCbm: Number(draft.cbm) || 0,
        note: !approve && item.note && item.note !== draft.note
          ? [item.note, draft.note && '审核备注：' + draft.note].filter(Boolean).join('\n')
          : draft.note,
      };
    });
    await runAction(`review-${activeBatch.id}`, () => onReviewBatch({
      batchId: activeBatch.id,
      containerDate: reviewDate,
      note: !approve && activeBatch.note && activeBatch.note !== reviewNote
        ? [activeBatch.note, reviewNote && '审核备注：' + reviewNote].filter(Boolean).join('\n')
        : reviewNote,
      approve,
      rejectionReason,
      items,
    }), approve ? '装柜审核通过，未认领货物将在认领后补入在途。' : '批次已退回，冻结库存已释放。');
    setRejectionReason('');
  }

  function patchReview(item: HaichuanLoadingItem, field: 'cartons' | 'quantity' | 'cbm' | 'note', value: string) {
    if (field === 'cartons') {
      const lot = data.warehouseLots.find((candidate) => candidate.id === item.warehouseLotId);
      if (!lot) {
        setMessage('无法找到对应的海川仓库存货，请刷新后重试。');
        return;
      }
      const cartons = Math.min(
        lot.remainingCartonCount,
        Math.max(0, Math.trunc(Number(value) || 0)),
      );
      const suggestion = cartons === 0 ? { productQuantity: 0, cbm: 0 } : calculateHaichuanLoadingSuggestion(lot, cartons);
      setReviewDrafts((current) => {
        const existing = current[item.id] ?? {
          cartons: item.requestedCartonCount,
          quantity: item.suggestedProductQuantity,
          cbm: item.suggestedCbm,
          note: item.note,
        };
        return {
          ...current,
          [item.id]: {
            ...existing,
            cartons,
            quantity: suggestion.productQuantity,
            cbm: suggestion.cbm,
          },
        };
      });
      return;
    }
    setReviewDrafts((current) => {
      const existing = current[item.id] ?? {
        cartons: item.requestedCartonCount,
        quantity: item.suggestedProductQuantity,
        cbm: item.suggestedCbm,
        note: item.note,
      };
      return { ...current, [item.id]: { ...existing, [field]: field === 'note' ? value : Number(value) || 0 } };
    });
  }

  function runExport(action: () => void, successMessage: string) {
    try {
      action();
      setMessage(successMessage);
    } catch (error) {
      setMessage(`导出失败：${formatErrorMessage(error)}`);
    }
  }

  function exportRejected(batch: HaichuanLoadingBatch) {
    const rows = batch.items.flatMap(item => {
      const pending = temporary(item.id);
      const shared = {
        装柜日期: batch.containerDate, 批次编号: batch.id, 库存批次: item.warehouseLotId,
        提交时间: batchTime(batch.submittedAt), 提交账号: batch.logisticsEmail || batch.logisticsUserId,
        批次备注: batch.note, 明细备注: item.note, 退回原因: batch.rejectionReason,
        退回时间: batchTime(batch.reviewedAt),
        审核人: profiles.find(person => person.id === batch.reviewedBy)?.email || batch.reviewedBy,
      };
      const main = {
        ...productExportValues(mainProductDetail(item.productDetails), item),
        类型: pending ? '暂收待认领' : '申报产品',
        原申报件数: item.requestedCartonCount,
        原申报产品数量: pending ? '待补' : item.suggestedProductQuantity,
        '原申报 CBM': pending ? '待补' : item.suggestedCbm,
        审核件数: item.approvedCartonCount ?? '',
        审核产品数量: pending ? '待补' : item.approvedProductQuantity ?? '',
        '审核 CBM': pending ? '待补' : item.approvedCbm ?? '',
        ...shared,
      };
      const children = mixedProductDetails(item.productDetails).map(detail => ({
        ...productExportValues(detail, item), 类型: '混装子项（件数计入主行）',
        混装产品数量: detail.quantity, '混装 CBM': detail.totalCbm, ...shared,
      }));
      return [main, ...children];
    });
    runExport(() => exportHaichuanTable(rows, '退回装柜_' + batch.containerDate + '_' + batch.id.slice(-10)),
      '已导出该批次的退回明细。');
  }

  function exportWarehouse() {
    const rows = visibleLots.flatMap((lot) => {
      const mainRow = {
        ...productExportValues(mainProductDetail(lot.productDetails), lot),
        采购总数量: temporary(lot.id) ? '待补' : lot.initialProductQuantity,
        入仓总件数: lot.initialCartonCount,
        剩余件数: lot.remainingCartonCount,
        冻结件数: lot.reservedCartonCount,
        每箱数量: temporary(lot.id) ? '待补' : lot.declaredUnitsPerCarton,
        尾箱数量: temporary(lot.id) ? '待补' : lot.declaredTailQuantity,
        剩余数量: temporary(lot.id) ? '待补' : lot.remainingProductQuantity,
        '剩余 CBM': temporary(lot.id) ? '待补' : lot.remainingCbm,
        状态: lot.hasPackingVariance ? '包装件数有差异' : warehouseStatusLabel(lot),
      };
      const mixedRows = mixedProductDetails(lot.productDetails).map((detail) => ({
        ...productExportValues(detail, lot),
        采购总数量: detail.quantity,
        入仓总件数: '',
        剩余件数: '',
        冻结件数: '',
        每箱数量: '',
        尾箱数量: '',
        剩余数量: detail.quantity,
        '剩余 CBM': detail.totalCbm,
        状态: mixedNote(detail),
      }));
      return [mainRow, ...mixedRows];
    });
    runExport(() => exportHaichuanTable(rows, '海川仓库库存'), `已导出海川仓库库存 ${rows.length} 行。`);
  }

  function exportReviewBatch() {
    if (!activeBatch) return;
    const rows = reviewRows.flatMap(({ item, draft, estimate }) => {
      const suggested = orderEstimate(item, item.requestedCartonCount);
      const fallback = { productName: item.productName, internalCode: item.internalCode, sku: item.sku };
      const mainRow = {
        ...productExportValues(mainProductDetail(item.productDetails), fallback),
        申报装柜件数: item.requestedCartonCount,
        最终装柜件数: draft.cartons,
        系统数量: temporary(item.id) ? suggested?.quantity ?? '待补' : item.suggestedProductQuantity,
        最终装柜数量: temporary(item.id) ? estimate?.quantity ?? '待补' : draft.quantity,
        '系统 CBM': temporary(item.id) ? suggested?.cbm ?? '待补' : item.suggestedCbm,
        '最终 CBM': temporary(item.id) ? estimate?.cbm ?? '待补' : draft.cbm,
        备注: draft.note,
      };
      const mixedRows = mixedProductDetails(item.productDetails).map((detail) => ({
        ...productExportValues(detail, fallback),
        申报装柜件数: '',
        最终装柜件数: '',
        系统数量: detail.quantity,
        最终装柜数量: '',
        '系统 CBM': detail.totalCbm,
        '最终 CBM': '',
        备注: mixedNote(detail),
      }));
      return [mainRow, ...mixedRows];
    });
    const moduleName = `海川装柜审核_${reviewDate || activeBatch.containerDate || '未填日期'}`;
    runExport(() => exportHaichuanTable(rows, moduleName), `已导出当前装柜审核批次 ${rows.length} 行。`);
  }

  function exportLoaded() {
    const rows = loadedProducts.flatMap(({ batch, item }) => {
      const fallback = { productName: item.productName, internalCode: item.internalCode, sku: item.sku };
      const mainRow = {
        ...productExportValues(mainProductDetail(item.productDetails), fallback),
        装柜日期: batch.containerDate,
        最终装柜件数: item.approvedCartonCount ?? item.requestedCartonCount,
        最终装柜数量: temporary(item.id) ? '待补' : item.approvedProductQuantity ?? item.suggestedProductQuantity,
        '最终 CBM': temporary(item.id) ? '待补' : item.approvedCbm ?? item.suggestedCbm,
        状态: loadingStatusLabel(batch.status),
        确认时间: batch.reviewedAt ? new Date(batch.reviewedAt).toLocaleString() : '-',
        备注: item.note || batch.note || '-',
      };
      const mixedRows = mixedProductDetails(item.productDetails).map((detail) => ({
        ...productExportValues(detail, fallback),
        装柜日期: batch.containerDate,
        最终装柜件数: '',
        最终装柜数量: detail.quantity,
        '最终 CBM': detail.totalCbm,
        状态: '混装子行',
        确认时间: '',
        备注: mixedNote(detail),
      }));
      return [mainRow, ...mixedRows];
    });
    runExport(() => exportHaichuanTable(rows, '海川已装柜'), `已导出已装柜产品 ${rows.length} 行。`);
  }

  const reviewTotals = (activeBatch?.items ?? []).reduce((sum,item) => {
    const cartons = reviewDrafts[item.id]?.cartons ?? item.requestedCartonCount;
    sum[temporary(item.id) ? 'unknown' : 'known'] += cartons;
    return sum;
  }, {unknown:0, known:0});
  const tabs = isLogistics
    ? [['scan', '扫码'], ['inbound', '待入仓'], ['warehouse', '仓库存货'], ['loaded', '已装柜']] as const
    : [['warehouse', '海川仓库库存'], ['review', '海川装柜审核'], ['loaded', '已装柜'], ['binding', '物流商绑定']] as const;

  return (
    <section className="panel">
      <div className="section-heading">
        <div>
          <h2>{isLogistics ? '海川物流工作台' : '海川仓库管理'}</h2>
          <p>海川登记剩货后提交装柜明细，我方审核通过后更新库存。</p>
        </div>
        <div className="section-heading-actions">
          {alibabaLogisticsEnabled && logistics.canRefreshAll && <RefreshAllAlibabaLogistics onUpdated={logistics.reload}/>}
          {!isLogistics && tab === 'warehouse' && <button type="button" disabled={visibleLots.length === 0} onClick={exportWarehouse}>导出 Excel</button>}
          {!isLogistics && tab === 'review' && <button type="button" disabled={!activeBatch || activeBatch.items.length === 0} onClick={exportReviewBatch}>导出当前批次</button>}
          {!isLogistics && tab === 'loaded' && <button type="button" disabled={loadedProducts.length === 0} onClick={exportLoaded}>导出 Excel</button>}
          <button type="button" onClick={() => void (tab === 'claims' ? refreshClaims() : onRefresh()).catch(e => setMessage(formatErrorMessage(e)))} disabled={Boolean(busyKey)}>刷新</button>
        </div>
      </div>
      <div className={isLogistics ? "tabs handheld-workflow-tabs" : "tabs"}>
        <button type="button" className={tab === 'claims' ? 'active' : ''} disabled={!!busyKey} onClick={() => {
          setMessage('');
          setTab('claims');
          void refreshClaims().catch(err => setMessage(formatErrorMessage(err)));
        }}>待认领货物（{openReceipts.length}）</button>
        {tabs.map(([key, title]) => <button key={key} type="button" className={tab === key ? 'active' : ''} onClick={() => { setTab(key); setScanSku(''); setSearch(''); }}>{title}</button>)}
      </div>
      {message && <div className="inline-notice">{message}</div>}

      {tab === 'claims' && <ClaimPanel receipts={receipts} allocations={data.allocations ?? []} data={data} isLogistics={isLogistics} onRefresh={refreshClaims} />}
      {(tab === 'inbound' || tab === 'warehouse') && (
        <div className="search-bar"><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索 SKU、产品名称、英文名称、内部编号" /></div>
      )}

      {tab === 'scan' && isLogistics && (
        <div className="barcode-workbench">
          <div className="barcode-mode-switch" role="group" aria-label="扫码业务类型">
            <button type="button" className={scanMode === 'inbound' ? 'active' : ''} onClick={() => { setScanMode('inbound'); setScanSku(''); }}>收货扫码</button>
            <button type="button" className={scanMode === 'warehouse' ? 'active' : ''} onClick={() => { setScanMode('warehouse'); setScanSku(''); }}>剩货扫码</button>
          </div>
          <BarcodeScanControl key={scanMode}
            value={scanSku}
            matchCount={scanMode === 'inbound' ? scannedInbound.length : scannedLots.length}
            targetLabel={scanMode === 'inbound' ? '待入仓' : '仓库存货'}
            onScan={handleScan}
            onClear={() => setScanSku('')}
          />

          {scanSku && scanMode === 'inbound' && scannedInbound.some(unresolved) && <p role="alert">已有同码暂收记录，请我方先核对认领。</p>}
          {scanSku && scanMode === 'inbound' && scannedInbound.length > 0 && <div className="barcode-workbench-results">
            {scannedInbound.map((item, index) => {
              const mainDetail = mainProductDetail(item.productDetails);
              const remainingCartons = Math.max(0, item.declaredTotalCartonCount - item.actualReceivedCartonCount);
              return <article className="mobile-record-card barcode-workbench-card barcode-match-card" key={item.id}>
                <div className="mobile-record-heading">
                  <div><strong>{mainDetail?.productName || item.productName || '-'}</strong><span>SKU：{mainDetail?.sku || item.sku || '-'}</span><span>内部编码：{mainDetail?.internalCode || item.internalCode || '-'}</span></div>
                  <div className="mobile-scan-badges"><span className="mobile-status-chip">{item.actualReceivedCartonCount > 0 ? '部分已入库' : '待入仓'}</span>{index === 0 && <span className="barcode-recommended-chip">建议处理</span>}</div>
                </div>
                <dl className="mobile-record-metrics">
                  <div><dt>采购总数量</dt><dd>{valueText(item.purchaseTotalQuantity)}</dd></div><div><dt>申报件数</dt><dd>{item.declaredTotalCartonCount}</dd></div><div><dt>已入库</dt><dd>{item.actualReceivedCartonCount}</dd></div><div><dt>剩余件数</dt><dd>{remainingCartons}</dd></div><div><dt>每件数量</dt><dd>{valueText(item.declaredUnitsPerCarton)}</dd></div><div><dt>总 CBM</dt><dd>{valueText(item.declaredTotalCbm)}</dd></div>
                </dl>
                {(item.purchaseNote || mixedProductDetails(item.productDetails).length > 0) && <div className="mobile-record-note">{item.purchaseNote && <span>采购备注：{item.purchaseNote}</span>}{mixedProductDetails(item.productDetails).map((detail) => <span key={detail.id}>{detail.productName || detail.sku}：{mixedNote(detail)}</span>)}</div>}
                <div className="mobile-record-form"><label>本次入库件数<input type="number" min="1" step="1" value={receiptDrafts[item.id] ?? Math.max(1, remainingCartons)} onChange={(event) => setReceiptDrafts((current) => ({ ...current, [item.id]: Number(event.target.value) }))} /></label><label>海川备注<input value={receiptNotes[item.id] ?? ''} onChange={(event) => setReceiptNotes((current) => ({ ...current, [item.id]: event.target.value }))} placeholder="本次入库备注" /></label></div>
                <div className="mobile-record-actions"><button type="button" disabled={Boolean(busyKey)} onClick={() => void confirmReceipt(item.id, 'partial')}>部分入库</button><button className="primary" type="button" disabled={Boolean(busyKey)} onClick={() => void confirmReceipt(item.id, 'complete')}>{busyKey === `receipt-${item.id}` ? '正在确认...' : '完成入库'}</button><button type="button" disabled={Boolean(busyKey)} onClick={() => void openReceiptHistory(item.id)}>入库历史</button></div>
              </article>;
            })}
          </div>}

          {scanMode === 'warehouse' && <>
            <div className="barcode-workbench-results">
              <p>单一可用批次每扫一次记 1 件剩货，可直接修改总件数。混装批次整批保留。同码多批次请勾选并填写剩货件数。</p>
              {scanSku && scannedLots.map((lot) => {
                const available = Math.max(0, lot.remainingCartonCount - lot.reservedCartonCount);
                const checked = selectedLots[lot.id] !== undefined;
                const mainDetail = mainProductDetail(lot.productDetails);
                return <article className={`mobile-record-card barcode-workbench-card barcode-match-card${checked ? ' selected' : ''}`} key={lot.id}>
                  <div className="mobile-record-heading"><div><strong>{mainDetail?.productName || lot.productName || '-'}</strong><span>SKU：{mainDetail?.sku || lot.sku || '-'}</span><span>内部编码：{mainDetail?.internalCode || lot.internalCode || '-'}</span></div><div className="mobile-scan-badges"><span className="mobile-status-chip">{lot.hasPackingVariance ? '包装件数有差异' : warehouseStatusLabel(lot)}</span></div></div>
                  <dl className="mobile-record-metrics"><div><dt>采购总数量</dt><dd>{temporary(lot.id) ? '待补' : valueText(lot.initialProductQuantity)}</dd></div><div><dt>入仓件数</dt><dd>{lot.initialCartonCount}</dd></div><div><dt>剩余件数</dt><dd>{lot.remainingCartonCount}</dd></div><div><dt>冻结件数</dt><dd>{lot.reservedCartonCount}</dd></div><div><dt>剩余数量</dt><dd>{temporary(lot.id) ? '待补' : valueText(lot.remainingProductQuantity)}</dd></div><div><dt>剩余 CBM</dt><dd>{temporary(lot.id) ? '待补' : valueText(lot.remainingCbm)}</dd></div></dl>
                  {mixedProductDetails(lot.productDetails).length > 0 && <div className="mobile-record-note">{mixedProductDetails(lot.productDetails).map((detail) => <span key={detail.id}>{detail.productName || detail.sku}：{mixedNote(detail)}</span>)}</div>}
                  <span>库存批次：{lot.id}</span>
                  <div className="mobile-record-selection"><label className="mobile-checkbox-label"><input type="checkbox" checked={checked} disabled={available <= 0 || lot.reservedCartonCount > 0 || Boolean(busyKey)} onChange={(event) => toggleLot(lot, event.target.checked)} />登记剩货</label><label>剩货件数<input type="number" min={lot.productDetails.length > 1 ? available : 1} max={available} step="1" disabled={!checked || Boolean(busyKey) || lot.productDetails.length > 1} value={checked ? selectedLots[lot.id] : 0} title={lot.productDetails.length > 1 ? '混装库存需整批留仓，避免拆散同一混装箱内商品' : ''} onChange={(event) => setSelectedLots((current) => ({ ...current, [lot.id]: Number(event.target.value) }))} /></label></div>
                </article>;
              })}
            </div>
            <div className="record-form barcode-loading-submit">
              <label>{labels.containerDate}<input type="date" value={containerDate} onChange={(event) => setContainerDate(event.target.value)} /></label>
              <label>{labels.note}<input value={batchNote} onChange={(event) => setBatchNote(event.target.value)} /></label>
              <div className="form-actions"><button type="button" disabled={!scanSku || selectableScannedLots.length === 0 || Boolean(busyKey)} onClick={() => setSelectedLots((current) => toggleAllHaichuanWarehouseLots(current, scannedLots))}>{allScannedLotsSelected ? '撤销当前 SKU 剩货' : `当前 SKU 全部留仓（${selectableScannedLots.length}）`}</button></div>
              {loadingPreview}
            </div>
          </>}
        </div>
      )}

      {isLogistics && fallbackCode && (tab === 'scan' || verifiedSearch === fallbackCode) &&
        <TemporaryReceipt barcode={fallbackCode} key={fallbackCode} existing={sameCode.length} onSaved={async () => {
          await onRefresh();
          setSearch('');
          setScanSku('');
          setMessage('暂收成功，已进入仓库及待认领列表。');
        }} />}

      {tab === 'inbound' && isLogistics && !fallbackCode && <>
        <div className="handheld-receipt-list">
          {pendingInbound.map((item) => {
            const mainDetail = mainProductDetail(item.productDetails);
            const remainingCartons = Math.max(0, item.declaredTotalCartonCount - item.actualReceivedCartonCount);
            return <article className="mobile-record-card" key={item.id}>
              <div className="mobile-record-heading">
                <div>
                  <strong>{mainDetail?.productName || item.productName || '-'}</strong>
                  <span>{mainDetail?.sku || item.sku || '-'}</span>
                  <span>内部编码：{mainDetail?.internalCode || item.internalCode || '-'}</span>
                </div>
                <span className="mobile-status-chip">{item.actualReceivedCartonCount > 0 ? '部分已入库' : '待入仓'}</span>
              </div>
              <dl className="mobile-record-metrics">
                <div><dt>采购总数量</dt><dd>{valueText(item.purchaseTotalQuantity)}</dd></div>
                <div><dt>申报件数</dt><dd>{item.declaredTotalCartonCount}</dd></div>
                <div><dt>已入库</dt><dd>{item.actualReceivedCartonCount}</dd></div>
                <div><dt>剩余件数</dt><dd>{remainingCartons}</dd></div>
                <div><dt>每件数量</dt><dd>{valueText(item.declaredUnitsPerCarton)}</dd></div>
                <div><dt>总 CBM</dt><dd>{valueText(item.declaredTotalCbm)}</dd></div>
              </dl>
              {(item.purchaseNote || mixedProductDetails(item.productDetails).length > 0) && <div className="mobile-record-note">
                {item.purchaseNote && <span>采购备注：{item.purchaseNote}</span>}
                {mixedProductDetails(item.productDetails).map((detail) => <span key={detail.id}>{detail.productName || detail.sku}：{mixedNote(detail)}</span>)}
              </div>}
              <div className="mobile-record-form">
                <label>本次入库件数<input type="number" min="1" step="1" value={receiptDrafts[item.id] ?? Math.max(1, remainingCartons)} onChange={(event) => setReceiptDrafts((current) => ({ ...current, [item.id]: Number(event.target.value) }))} /></label>
                <label>海川备注<input value={receiptNotes[item.id] ?? ''} onChange={(event) => setReceiptNotes((current) => ({ ...current, [item.id]: event.target.value }))} placeholder="本次入库备注" /></label>
              </div>
              <div className="mobile-record-actions">
                <button type="button" disabled={Boolean(busyKey)} onClick={() => void confirmReceipt(item.id, 'partial')}>部分入库</button>
                <button className="primary" type="button" disabled={Boolean(busyKey)} onClick={() => void confirmReceipt(item.id, 'complete')}>{busyKey === `receipt-${item.id}` ? '正在确认...' : '完成入库'}</button>
                <button type="button" disabled={Boolean(busyKey)} onClick={() => void openReceiptHistory(item.id)}>入库历史</button>
              </div>
            </article>;
          })}
          {pendingInbound.length === 0 && <div className="mobile-empty-state">暂无待入仓记录</div>}
        </div>
        <div className="table-wrap haichuan-table-wrap handheld-desktop-receipts">
          <table className="haichuan-table">
            <thead><tr><th className="haichuan-pin haichuan-pin-product">{labels.productName}</th><th className="haichuan-pin haichuan-pin-english">英文名称</th><th className="haichuan-pin haichuan-pin-code">{labels.internalCode}</th><th className="haichuan-pin haichuan-pin-sku">{labels.sku}</th><th>{labels.purchaseTotalQuantity}</th><th>申报总件数</th><th>已入库件数</th><th>参考剩余件数</th><th>{labels.unitsPerCarton}</th><th>{labels.tailQuantity}</th><th>{labels.totalCbm}</th><th>采购备注</th><th>本次入库件数</th><th>海川备注</th><th>{labels.status}</th><th>{labels.actions}</th>{alibabaLogisticsEnabled && <th>1688物流状态</th>}</tr></thead>
            <tbody>
              {pendingInbound.map((item) => {
                const mainDetail = mainProductDetail(item.productDetails);
                return <Fragment key={item.id}>
                  <tr>
                    {productCells(mainDetail, item)}
                    <td>{valueText(item.purchaseTotalQuantity)}</td><td>{item.declaredTotalCartonCount}</td><td>{item.actualReceivedCartonCount}</td><td>{Math.max(0, item.declaredTotalCartonCount - item.actualReceivedCartonCount)}</td>
                    <td>{valueText(item.declaredUnitsPerCarton)}</td><td>{valueText(item.declaredTailQuantity)}</td><td>{valueText(item.declaredTotalCbm)}</td>
                    <td><span className="cell-ellipsis" title={item.purchaseNote || '-'}>{item.purchaseNote || '-'}</span></td>
                    <td><input type="number" min="1" step="1" value={receiptDrafts[item.id] ?? Math.max(1, item.declaredTotalCartonCount - item.actualReceivedCartonCount)} onChange={(event) => setReceiptDrafts((current) => ({ ...current, [item.id]: Number(event.target.value) }))} /></td>
                    <td><input value={receiptNotes[item.id] ?? ''} onChange={(event) => setReceiptNotes((current) => ({ ...current, [item.id]: event.target.value }))} placeholder="本次入库备注" /></td>
                    <td>{item.actualReceivedCartonCount > 0 ? '部分已入库' : '待入仓'}</td>
                    <td className="row-actions"><button type="button" disabled={Boolean(busyKey)} onClick={() => void confirmReceipt(item.id, 'partial')}>部分入库</button><button className="primary" type="button" disabled={Boolean(busyKey)} onClick={() => void confirmReceipt(item.id, 'complete')}>{busyKey === `receipt-${item.id}` ? '正在确认...' : '完成入库'}</button><button type="button" disabled={Boolean(busyKey)} onClick={() => void openReceiptHistory(item.id)}>入库历史</button></td>
                    {alibabaLogisticsEnabled && <td>{inboundLogistics(item.purchaseRecordId)}</td>}
                  </tr>
                  {mixedProductDetails(item.productDetails).map((detail) => <tr className="mixed-child-row" key={`${item.id}:${detail.id}`}>
                    {productCells(detail, item)}<td>{valueText(detail.quantity)}</td><td /><td /><td /><td /><td /><td>{valueText(detail.totalCbm)}</td><td /><td /><td /><td>{mixedNote(detail)}</td><td />
                  </tr>)}
                </Fragment>;
              })}
              {pendingInbound.length === 0 && <tr><td colSpan={alibabaLogisticsEnabled ? 17 : 16}>暂无待入仓记录</td></tr>}
            </tbody>
          </table>
        </div>
      </> }

      {tab === 'warehouse' && (
        <>
          {isLogistics && (
            <div className="record-form">
              <label>{labels.containerDate}<input type="date" value={containerDate} onChange={(event) => setContainerDate(event.target.value)} /></label>
              <label>{labels.note}<input value={batchNote} onChange={(event) => setBatchNote(event.target.value)} /></label>
              <div className="form-actions"><button type="button" disabled={selectableVisibleLots.length === 0 || Boolean(busyKey)} onClick={toggleAllVisibleLots}>{allVisibleLotsSelected ? '撤销当前列表剩货' : `当前列表全部留仓（${selectableVisibleLots.length}）`}</button></div>
              {loadingPreview}
            </div>
          )}
          <div className={isLogistics ? "table-wrap haichuan-table-wrap hc-stock-list" : "table-wrap haichuan-table-wrap"}>
            <table className="haichuan-table">
              <thead><tr>{isLogistics && <th className="hc-stock-check">
                <div><label><input type="checkbox" aria-label="全选当前列表剩货"
                  ref={node => { if (node) node.indeterminate = visibleSelectedCount > 0 && !allVisibleLotsSelected; }}
                  checked={allVisibleLotsSelected} disabled={!selectableVisibleLots.length || !!busyKey}
                  onChange={toggleAllVisibleLots} />全选</label>剩货件数</div>
              </th>}<th className="haichuan-pin haichuan-pin-product">{labels.productName}</th><th className="haichuan-pin haichuan-pin-english">英文名称</th><th className="haichuan-pin haichuan-pin-code">{labels.internalCode}</th><th className="haichuan-pin haichuan-pin-sku">{labels.sku}</th><th>{labels.purchaseTotalQuantity}</th><th>入仓总件数</th><th>剩余件数</th><th>冻结件数</th><th>{labels.unitsPerCarton}</th><th>{labels.tailQuantity}</th><th>剩余数量</th><th>剩余 CBM</th><th>{labels.status}</th>{!isLogistics && <th>{labels.actions}</th>}</tr></thead>
              <tbody>
                {visibleLots.map((lot) => {
                  const available = Math.max(0, lot.remainingCartonCount - lot.reservedCartonCount);
                  const checked = selectedLots[lot.id] !== undefined;
                  const mainDetail = mainProductDetail(lot.productDetails);
                  return (
                    <Fragment key={lot.id}>
                      <tr>
                        {isLogistics && <td className="hc-stock-check"><div>
                          <input type="checkbox" aria-label={lot.productName + " 留仓"} checked={checked} disabled={available <= 0 || lot.reservedCartonCount > 0 || Boolean(busyKey)} onChange={(event) => toggleLot(lot, event.target.checked)} />
                          <input type="number" aria-label={lot.productName + " 剩货件数"} min={lot.productDetails.length > 1 ? available : 1} max={available} step="1" disabled={!checked || Boolean(busyKey) || lot.productDetails.length > 1} value={checked ? selectedLots[lot.id] : 0} title={lot.productDetails.length > 1 ? '混装库存需整批留仓，避免拆散同一混装箱内商品' : ''} onChange={(event) => setSelectedLots((current) => ({ ...current, [lot.id]: Number(event.target.value) }))} />
                        </div></td>}
                        {productCells(mainDetail, lot)}
                        <td>{temporary(lot.id) ? '待补' : valueText(lot.initialProductQuantity)}</td><td>{lot.initialCartonCount}</td><td>{lot.remainingCartonCount}</td><td>{lot.reservedCartonCount}</td>
                        <td>{temporary(lot.id) ? '待补' : valueText(lot.declaredUnitsPerCarton)}</td><td>{temporary(lot.id) ? '待补' : valueText(lot.declaredTailQuantity)}</td>
                        <td>{temporary(lot.id) ? '待补' : valueText(lot.remainingProductQuantity)}</td><td>{temporary(lot.id) ? '待补' : valueText(lot.remainingCbm)}</td>
                        <td>{lot.hasPackingVariance ? '包装件数有差异' : warehouseStatusLabel(lot)}</td>
                        {!isLogistics && (temporary(lot.id) ? <td>待认领</td> : <td className="row-actions"><button type="button" disabled={Boolean(busyKey)} onClick={() => openQuantityDialog(lot)}>修改数量</button><button className="danger" type="button" disabled={Boolean(busyKey)} onClick={() => setDeleteLot(lot)}>删除</button></td>)}
                      </tr>
                      {mixedProductDetails(lot.productDetails).map((detail) => <tr className="mixed-child-row" key={`${lot.id}:${detail.id}`}>
                        {isLogistics && <td className="hc-stock-check" />}{productCells(detail, lot)}<td>{valueText(detail.quantity)}</td><td /><td /><td /><td /><td /><td>{valueText(detail.quantity)}</td><td>{valueText(detail.totalCbm)}</td><td>{mixedNote(detail)}</td>{!isLogistics && <td />}
                      </tr>)}
                    </Fragment>
                  );
                })}
                {visibleLots.length === 0 && <tr><td colSpan={14}>暂无海川仓库存货</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'review' && !isLogistics && (
        <div className="split-layout">
          <div className="batch-list">
            {submittedBatches.map((batch) => <button key={batch.id} type="button" className={activeBatch?.id === batch.id ? 'active' : ''} onClick={() => setActiveBatchId(batch.id)}>{batch.containerDate} · {batch.items.length}项 · 审核中</button>)}
            {submittedBatches.length === 0 && <p>暂无待审核批次</p>}
          </div>
          {activeBatch && (
            <div className="batch-detail">
              <p>正常 {reviewTotals.known} 件 · 待认领 {reviewTotals.unknown} 件 · 合计 {reviewTotals.known + reviewTotals.unknown} 件</p>
              {reviewTotals.unknown > 0 && <p className="form-hint">待认领货物仅记录装柜去向，认领后补齐数量、立方和海运在途。</p>}
              <div className="record-form">
                <label>{labels.containerDate}<input type="date" value={reviewDate} onChange={(event) => setReviewDate(event.target.value)} /></label>
                <label>审核备注<input value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} /></label>
                <label>退回原因<input value={rejectionReason} onChange={(event) => setRejectionReason(event.target.value)} /></label>
              </div>
              {(invalidRows.length > 0 || errorsOnly) && <div ref={reviewCheck} className="review-check">
                <span role="status">{invalidRows.length ? `有 ${invalidRows.length} 项异常，请修正后再确认装柜` : '异常已修正，请核对整批明细'}</span>
                <button type="button" aria-pressed={errorsOnly} onClick={() => setErrorsOnly(!errorsOnly)}>
                  {errorsOnly ? '显示全部' : '只看异常'}
                </button>
              </div>}
              <div className="table-wrap haichuan-table-wrap"><table className="haichuan-table">
                <thead><tr><th className="haichuan-pin haichuan-pin-product">{labels.productName}</th><th className="haichuan-pin haichuan-pin-english">英文名称</th><th className="haichuan-pin haichuan-pin-code">{labels.internalCode}</th><th className="haichuan-pin haichuan-pin-sku">{labels.sku}</th><th>申报装柜件数</th><th>最终装柜件数</th><th>系统数量</th><th>最终装柜数量</th><th>系统 CBM</th><th>最终 CBM</th><th>{labels.note}</th></tr></thead>
                <tbody>{(errorsOnly && invalidRows.length ? invalidRows : reviewRows).map(({ item, draft, issue, estimate }) => {
                  const lot = data.warehouseLots.find((candidate) => candidate.id === item.warehouseLotId);
                  const mainDetail = mainProductDetail(item.productDetails);
                  return <Fragment key={item.id}>
                    <tr className={issue ? "review-error" : undefined}>{productCells(mainDetail, { productName: item.productName, internalCode: item.internalCode, sku: item.sku }, issue)}<td>{item.requestedCartonCount}</td><td><input type="number" min="0" max={lot?.remainingCartonCount} step="1" value={draft.cartons} onChange={(event) => patchReview(item, 'cartons', event.target.value)} /></td>{temporary(item.id) ? <td colSpan={4}>{estimate
                      ? `已登记 · 预计 ${estimate.quantity} 个 / ${estimate.cbm} CBM，审核后入账`
                      : '待认领后补齐'}</td> : <><td>{valueText(item.suggestedProductQuantity)}{item.isEstimated ? '（系统估算）' : ''}</td><td><input type="number" min="0" value={draft.quantity} onChange={(event) => patchReview(item, 'quantity', event.target.value)} /></td><td>{valueText(item.suggestedCbm)}</td><td><input type="number" min="0" step="0.0001" value={draft.cbm} onChange={(event) => patchReview(item, 'cbm', event.target.value)} /></td></>}<td><input value={draft.note} onChange={(event) => patchReview(item, 'note', event.target.value)} /></td></tr>
                    {mixedProductDetails(item.productDetails).map((detail) => <tr className="mixed-child-row" key={`${item.id}:${detail.id}`}>
                      {productCells(detail, { productName: item.productName, internalCode: item.internalCode, sku: item.sku })}<td /><td /><td>{valueText(detail.quantity)}</td><td /><td>{valueText(detail.totalCbm)}</td><td /><td>{mixedNote(detail)}</td>
                    </tr>)}
                  </Fragment>;
                })}</tbody>
              </table></div>
              <div className="form-actions"><button className="primary" type="button" disabled={Boolean(busyKey) || activeBatch.items.length === 0} onClick={() => void reviewBatch(true)}>{busyKey ? '正在处理...' : reviewTotals.unknown ? '确认装柜审核' : '确认进入海运在途'}</button><button type="button" disabled={Boolean(busyKey)} onClick={() => void reviewBatch(false)}>退回海川</button></div>
            </div>
          )}
        </div>
      )}

      {tab === 'loaded' && (
        <div className="table-wrap haichuan-table-wrap"><table className="haichuan-table">
          <thead><tr><th className="haichuan-pin haichuan-pin-product">{labels.productName}</th><th className="haichuan-pin haichuan-pin-english">英文名称</th><th className="haichuan-pin haichuan-pin-code">{labels.internalCode}</th><th className="haichuan-pin haichuan-pin-sku">{labels.sku}</th><th>{labels.containerDate}</th><th>最终装柜件数</th><th>最终装柜数量</th><th>最终 CBM</th><th>{labels.status}</th><th>确认时间</th><th>{labels.note}</th></tr></thead>
          <tbody>{loadedProducts.map(({ batch, item }) => {
            const fallback = { productName: item.productName, internalCode: item.internalCode, sku: item.sku };
            return <Fragment key={`${batch.id}-${item.id}`}>
              <tr>{productCells(mainProductDetail(item.productDetails), fallback)}<td>{batch.containerDate}</td><td>{item.approvedCartonCount ?? item.requestedCartonCount}</td><td>{temporary(item.id) ? '待补' : valueText(item.approvedProductQuantity ?? item.suggestedProductQuantity)}</td><td>{temporary(item.id) ? '待补' : valueText(item.approvedCbm ?? item.suggestedCbm, 8)}</td><td>{loadingStatusLabel(batch.status)}</td><td>{batch.reviewedAt ? new Date(batch.reviewedAt).toLocaleString() : '-'}</td><td>{item.note || batch.note || '-'}</td></tr>
              {mixedProductDetails(item.productDetails).map((detail) => <tr className="mixed-child-row" key={`${batch.id}:${item.id}:${detail.id}`}>
                {productCells(detail, fallback)}<td>{batch.containerDate}</td><td /><td>{valueText(detail.quantity)}</td><td>{valueText(detail.totalCbm, 8)}</td><td>混装子行</td><td /><td>{mixedNote(detail)}</td>
              </tr>)}
            </Fragment>;
          })}{loadedProducts.length === 0 && <tr><td colSpan={11}>暂无已装柜产品</td></tr>}</tbody>
        </table></div>
      )}

      {tab === 'binding' && !isLogistics && (
        <div className="table-wrap"><table>
          <thead><tr><th>显示名称</th><th>登录邮箱</th><th>角色</th><th>物流商类型</th><th>{labels.actions}</th></tr></thead>
          <tbody>{profiles.filter((item) => item.role === 'logistics').map((item) => <LogisticsBindingRow key={item.id} profile={item} busy={Boolean(busyKey)} onSave={async (next) => { await runAction(`profile-${item.id}`, () => onSaveProfile(next), '物流商账号绑定已保存。'); }} />)}{profiles.every((item) => item.role !== 'logistics') && <tr><td colSpan={5}>暂无物流商账号</td></tr>}</tbody>
        </table></div>
      )}

      {rejectedBatches.length > 0 && (tab === 'warehouse' || tab === 'review') && (
        <details className="haichuan-rejections">
          <summary>已退回装柜批次（{rejectedBatches.length}）</summary>
          <div className="table-wrap"><table>
            <thead><tr><th>装柜日期</th><th>提交时间</th><th>申报件数</th><th>退回原因</th><th>操作</th></tr></thead>
            <tbody>{rejectedBatches.map(batch => <tr key={batch.id}>
              <td title={batch.id}>{batch.containerDate}</td>
              <td>{batchTime(batch.submittedAt)}</td>
              <td>{batch.items.length ? batch.items.reduce((sum, item) => sum + item.requestedCartonCount, 0) : '—'}</td>
              <td>{batch.rejectionReason || '未填写'}</td>
              <td>{batch.items.length ? <button type="button" onClick={() => exportRejected(batch)}>下载明细</button> : '历史明细缺失'}</td>
            </tr>)}</tbody>
          </table></div>
        </details>
      )}

      {quantityLot && (() => {
        const nextTotal = Number(quantityDraft);
        const preview = previewHaichuanWarehouseQuantity(quantityLot, nextTotal);
        return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busyKey) setQuantityLot(null); }}>
          <div className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="haichuan-quantity-title">
            <h3 id="haichuan-quantity-title">修改采购总数量</h3>
            <p><strong>{quantityLot.productName || quantityLot.sku}</strong></p>
            <div className="confirm-summary">
              <span>原采购总数量<strong>{valueText(quantityLot.initialProductQuantity)}</strong></span>
              <span>已装柜数量<strong>{valueText(preview.consumed)}</strong></span>
              <span>修改后剩余数量<strong>{valueText(preview.remaining)}</strong></span>
              <span>修改后剩余 CBM<strong>{valueText(preview.remainingCbm, 8)}</strong></span>
            </div>
            <label>新采购总数量<input type="number" min={preview.consumed} step="1" value={quantityDraft} autoFocus onChange={(event) => setQuantityDraft(event.target.value)} /></label>
            {(quantityLot.reservedCartonCount > 0) && <div className="inline-error">该库存存在冻结件数，暂时不能修改。</div>}
            <div className="form-actions"><button type="button" disabled={Boolean(busyKey)} onClick={() => setQuantityLot(null)}>取消</button><button className="primary" type="button" disabled={Boolean(busyKey) || quantityLot.reservedCartonCount > 0 || !preview.valid} onClick={() => void saveWarehouseQuantity()}>{busyKey ? '正在保存...' : '确认修改'}</button></div>
          </div>
        </div>;
      })()}

      {deleteLot && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busyKey) setDeleteLot(null); }}>
        <div className="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="haichuan-delete-title">
          <h3 id="haichuan-delete-title">确认删除海川仓库记录？</h3>
          <p><strong>{deleteLot.productName || '-'}</strong></p>
          <p>SKU：{deleteLot.sku || '-'}</p>
          <div className="inline-error">删除后不可恢复；如果这是混装记录，主产品及全部混装子产品会整组删除，并将采购订单退回“我的采购订单”。</div>
          {(deleteLot.remainingProductQuantity !== deleteLot.initialProductQuantity || deleteLot.reservedCartonCount > 0) && <div className="inline-error">该记录已有装柜数量或冻结件数，当前不能删除。</div>}
          <div className="form-actions"><button type="button" disabled={Boolean(busyKey)} onClick={() => setDeleteLot(null)}>取消</button><button className="danger" type="button" disabled={Boolean(busyKey) || deleteLot.remainingProductQuantity !== deleteLot.initialProductQuantity || deleteLot.reservedCartonCount > 0} onClick={() => void confirmDeleteWarehouseLot()}>{busyKey ? '正在删除...' : '确认删除'}</button></div>
        </div>
      </div>}

      {historyItemId && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setHistoryItemId(''); }}>
        <div className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="receipt-history-title">
          <h3 id="receipt-history-title">入库历史</h3>
          <div className="table-wrap"><table><thead><tr><th>操作时间</th><th>类型</th><th>本次件数</th><th>累计件数</th><th>海川备注</th></tr></thead><tbody>
            {receiptHistory.map((event) => <tr key={event.id}><td>{event.createdAt ? new Date(event.createdAt).toLocaleString() : '-'}</td><td>{event.receiptType === 'complete' ? '完成入库' : '部分入库'}</td><td>{event.receivedCartonCount}</td><td>{event.cumulativeReceivedCartonCount}</td><td>{event.logisticsNote || '-'}</td></tr>)}
            {receiptHistory.length === 0 && <tr><td colSpan={5}>暂无入库历史</td></tr>}
          </tbody></table></div>
          <div className="form-actions"><button type="button" onClick={() => setHistoryItemId('')}>关闭</button></div>
        </div>
      </div>}
    </section>
  );
}

function LogisticsBindingRow({ profile, busy, onSave }: { profile: AppProfile; busy: boolean; onSave: (profile: AppProfile) => Promise<void> }) {
  const [providerType, setProviderType] = useState(profile.logisticsProviderType);
  useEffect(() => setProviderType(profile.logisticsProviderType), [profile.logisticsProviderType]);
  return <tr><td>{profile.displayName}</td><td>{profile.email}</td><td>物流商</td><td><select value={providerType} onChange={(event) => setProviderType(event.target.value as AppProfile['logisticsProviderType'])}><option value="">未绑定</option><option value="container">整柜物流商</option><option value="haichuan">海川物流商</option></select></td><td><button type="button" disabled={busy} onClick={() => void onSave({ ...profile, logisticsProviderType: providerType })}>保存</button></td></tr>;
}
