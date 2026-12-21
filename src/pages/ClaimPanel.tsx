import { mapInbound } from '../utils/haichuanStorage';
import { ReceiptPhoto } from './ReceiptPhoto';
import { useEffect, useRef, useState } from 'react';
import * as XLSX from 'xlsx-js-style';
import { supabase } from '../lib/supabase';
import type { HaichuanData } from '../types';
import type { Allocation, Receipt } from '../utils/provisional';
import { formatErrorMessage } from '../utils/errors';
import './claim-panel.css';

type Props = {
  receipts: Receipt[];
  allocations: Allocation[];
  data: HaichuanData;
  isLogistics: boolean;
  onRefresh: () => Promise<void>;
};

const beijing = (date: string | null) => date
  ? new Date(Date.parse(date) + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ') : '';
const status = (r: Receipt) => r.claimed_at ? (r.auto_claim ? '自动认领' : '人工认领')
  : r.inbound_id ? (r.reserved ? '已登记，待审核' : '已登记，待确认') : '待认领';

function Photos({ receipt }: { receipt: Receipt }) {
  const [links, setLinks] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    async function load() {
      if (!supabase) throw new Error('未连接到存储服务');
      const { data, error } = await supabase.storage.from('hc-photos').createSignedUrls(receipt.photos, 600);
      if (error) throw error;
      if (active) {
        setLinks(data.map(item => item.signedUrl).filter((url): url is string => !!url));
        setError(data.some(item => !item.signedUrl) ? '部分照片无法访问' : '');
      }
    }
    load().catch(e => { if (active) setError(formatErrorMessage(e)); });
    return () => { active = false; };
  }, [receipt.photos, retry]);
  return <div>
    <div className="hc-photo-grid">
      {links.map((url, i) => <ReceiptPhoto key={url} source={url} index={i} onRetry={() => setRetry(n => n+1)} />)}
    </div>
    {error ? <p>{error} <button type="button" onClick={() => setRetry(n => n+1)}>重试</button></p> : !links.length && '正在加载照片…'}
  </div>;
}

export function ClaimPanel({ receipts, allocations, data, isLogistics, onRefresh }: Props) {
  const [day, setDay] = useState('');
  const [barcode, setBarcode] = useState('');
  const [filter, setFilter] = useState('待认领');
  const [photo, setPhoto] = useState(new URLSearchParams(location.search).get('hcPhoto'));
  const [editing, setEditing] = useState('');
  const batchMap = new Map(data.loadingBatches.map(b => [b.id, b]));
  const purchases = new Map(data.inboundItems.map(i => [i.id, i.purchaseRecordId]));
  const groups = new Map<string, Allocation[]>();
  for (const a of allocations) {
    if (!groups.has(a.receipt_id)) groups.set(a.receipt_id, []);
    groups.get(a.receipt_id)!.push(a);
  }
  const rows = receipts.map(r => {
    const items = groups.get(r.id) ?? [];
    const approved = items.filter(a => Number(a.approved) > 0 && batchMap.get(a.batch_id)?.status === 'approved');
    const history = items.map(a => {
      const b = batchMap.get(a.batch_id);
      const outcome = b?.status === 'approved' ? `通过${a.approved ?? 0}件` : b?.status === 'rejected' ? '退回' : '待审核';
      return `${b?.containerDate ?? ''} ${a.batch_id} 申报${a.requested}件 / ${outcome}`;
    }).join('；');
    return { r, approved, history, loaded: approved.reduce((sum, a) => sum + Number(a.approved), 0),
      purchase: r.inbound_id ? purchases.get(r.inbound_id) || r.inbound_id : '', time: beijing(r.created_at) };
  });
  const visible = rows.filter(({ r, time, loaded }) => photo ? r.id === photo :
    time.startsWith(day) && r.barcode.toUpperCase().includes(barcode.trim().toUpperCase()) &&
    (filter === '全部' || (filter === '待认领' && !r.claimed_at) || (filter === '已认领' && r.claimed_at)
      || (filter === '已登记' && r.inbound_id && !r.claimed_at) || (filter === '待审核' && r.reserved > 0)
      || (filter === '已装柜' && loaded > 0) || (filter === '在仓' && r.remaining > r.reserved)));

  function download(date?: string) {
    const selected = rows.filter(({ r, time }) => date ? time.startsWith(date) : !r.claimed_at);
    if (!selected.length) return window.alert('没有符合条件的暂收单');
    const sheet = XLSX.utils.aoa_to_sheet([
      ['暂收单号','条码','实收件数','在仓可用','待审核','已装柜','柜次及分配','收货人','收货时间（北京）','备注','认领状态','采购单','认领人','认领时间（北京）','照片'],
      ...selected.map(({ r, loaded, history, time, purchase }) => [
        r.id, String(r.barcode), r.cartons, r.remaining - r.reserved, r.reserved, loaded, history, r.created_by,
        time, r.note, status(r), purchase, r.claimed_by || '', beijing(r.claimed_at), r.photos.length ? '登录查看照片' : ''
      ])
    ]);
    selected.forEach(({ r }, index) => {
      sheet['B' + (index + 2)].z = '@';
      if (!r.photos.length) return;
      const url = new URL(location.pathname, location.origin);
      url.searchParams.set('hcPhoto', r.id);
      sheet['O' + (index + 2)].l = { Target: url.href };
    });
    sheet['!cols'] = [38,24,12,12,12,12,65,36,24,30,22,38,36,24,18].map(wch => ({ wch }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, '海川暂收');
    XLSX.writeFile(book, `海川暂收-${date || '全部未认领'}.xlsx`);
  }

  return <section className="hc-claims">
    <div className="hc-row">
      {photo ? <button type="button" onClick={() => {
        const url = new URL(location.href);
        url.searchParams.delete('hcPhoto');
        window.history.replaceState(window.history.state, '', url);
        setPhoto(null);
      }}>返回列表</button> : <>
        <label>收货日（北京）<input type="date" value={day} onChange={e => setDay(e.target.value)} /></label>
        <input aria-label="搜索条码" placeholder="搜索条码" value={barcode} onChange={e => setBarcode(e.target.value)} />
        <select aria-label="状态" value={filter} onChange={e => setFilter(e.target.value)}>
          {['全部','待认领','已登记','已认领','在仓','待审核','已装柜'].map(s => <option key={s}>{s}</option>)}
        </select>
        {!isLogistics && <>
          <button type="button" disabled={!day} onClick={() => download(day)}>导出当日全部</button>
          <button type="button" onClick={() => download()}>导出全部未认领</button>
        </>}
      </>}
      <span>共 {visible.length} 单</span>
    </div>
    {!visible.length && <p>{photo ? '暂收单不存在或无权查看' : '没有符合条件的暂收单'}</p>}
    {visible.map(({ r, approved, history, loaded, purchase, time }) => {
      const late = !r.claimed_at && Date.now() - Date.parse(r.created_at) > 86400000;
      const open = editing === r.id;
      return <article key={r.id}>
        <div className="hc-row">
          <strong>{r.barcode}</strong>
          <b style={{ color: late ? '#bb2121' : undefined }}>{status(r)}{late && ' · 超过24小时'}</b>
          <span>实收 {r.cartons} 件</span><span>在仓可用 {r.remaining - r.reserved} 件</span>
          <span>待审 {r.reserved} 件</span><span>已装柜 {loaded} 件</span>
          {!isLogistics && !r.claimed_at && <button type="button" className="primary" onClick={() => setEditing(open ? '' : r.id)}>
            {open ? '收起' : r.reserved ? '登记认领意向' : '人工认领'}
          </button>}
        </div>
        <div>{time} · 收货人 {r.created_by} · 暂收单 {r.id}</div>
        {r.note && <div>备注：{r.note}</div>}
        {history && <div>{history}</div>}
        {purchase && <div>采购单 {purchase} {r.claimed_by} {beijing(r.claimed_at)}</div>}
        {!!r.photos.length && <PhotoList receipt={r} expanded={!!photo || open} />}
        {open && !isLogistics && !r.claimed_at && <ClaimForm receipt={r} approved={approved} data={data} onRefresh={onRefresh} />}
      </article>;
    })}
  </section>;
}

function PhotoList({ receipt, expanded }: { receipt: Receipt; expanded: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(expanded);
  useEffect(() => {
    if (!box.current || expanded || !window.IntersectionObserver) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {rootMargin:'240px'});
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [expanded]);
  return <div ref={box} style={{minHeight:80}}>
    {visible && <Photos receipt={receipt} />}
  </div>;
}

function ClaimForm({ receipt: r, approved, data, onRefresh }: Pick<Props, 'data' | 'onRefresh'> & {
  receipt: Receipt; approved: Allocation[];
}) {
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState(r.inbound_id || '');
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  const sameSku = (sku: string) => sku.trim().toUpperCase() === r.barcode.trim().toUpperCase();
  const candidates = data.inboundItems.filter(i => i.status === 'pending_receipt' && !i.actualReceivedCartonCount && (!r.inbound_id || r.inbound_id === i.id) &&
    [i.purchaseRecordId, i.sku, i.productName, i.internalCode, i.manufacturerName].join(' ').toUpperCase().includes(search.trim().toUpperCase()))
    .sort((a, b) => Number(sameSku(b.sku)) - Number(sameSku(a.sku)));
  const selected = candidates.find(i => i.id === selection);
  const [preview, setPreview] = useState<ReturnType<typeof mapInbound>>();
  useEffect(() => {
    setPreview(undefined);
    if (!selected || !supabase) return;
    let active = true;
    setMessage('正在核对购货单…');
    void supabase.rpc('hc_claim_preview', { p_inbound_id: selected.id }).then(({ data, error }) => {
      if (!active) return;
      if (error || !data) return setMessage(error ? formatErrorMessage(error) : '未找到购货单');
      setPreview(mapInbound(data));
      setMessage('');
    });
    return () => { active = false; };
  }, [selected]);
  const item = selected && preview?.id === selected.id ? preview : undefined;
  const total = item?.purchaseTotalQuantity || 0;
  const units = item?.declaredUnitsPerCarton || 0;
  const diff = r.cartons - (item?.declaredTotalCartonCount || 0);
  const mixed = item?.productDetails.some(d => d.isMixed);
  const standard = !mixed && !diff && !item?.declaredTailQuantity && units > 0 && units * r.cartons === total;
  const quantities = Object.fromEntries(approved.map(a => [a.id, Number(draft[a.id] ??
    (a.approved === r.cartons ? total : (a.approved || 0) * units))]));
  const rest = total - Object.values(quantities).reduce((sum, q) => sum + q, 0);
  const warning = !item ? '' : !total || !item.productName || !item.sku || !item.internalCode || !(item.declaredTotalCbm > 0)
    ? '请先补齐采购单的品名、SKU、内部编码、产品数量及立方。'
    : r.reserved && !standard ? '有件数差异、尾箱或混装时，请等待审核结束再认领。'
    : mixed && approved.length + Number(!!r.remaining) > 1 ? '混装货分散在多处，请先核对并拆分采购资料。'
    : !r.reserved && (Object.values(quantities).some(q => !Number.isSafeInteger(q) || q <= 0)
        || (r.remaining ? rest <= 0 : rest !== 0)) ? '请核对各柜产品数量与留仓余量，合计应等于采购总数量。' : '';

  async function submit() {
    if (busy || done || !item || warning) return;
    const action = r.reserved ? '登记意向，审核结束后重新校验' : '按实收件数完成入仓并分配全部采购数量';
    if (!window.confirm(`${action}？\n条码 ${r.barcode} → SKU ${item.sku}\n采购单 ${item.purchaseRecordId}\n实收 ${r.cartons} 件，申报 ${item.declaredTotalCartonCount} 件，产品共 ${total} 个，${item.declaredTotalCbm} CBM。`)) return;
    setBusy(true);
    setMessage('');
    try {
      if (!supabase) throw new Error('未连接到数据库');
      const result = await supabase.rpc('hc_claim', {
        p_receipt_id: r.id, p_inbound_id: item.id, p_quantities: {
          ...(r.reserved ? {} : quantities),
          _order: [total, item.declaredTotalCbm, item.declaredTotalCartonCount, units, item.declaredTailQuantity],
        }
      });
      if (result.error) throw result.error;
      setDone(true);
      setMessage(result.data === 'pending' ? '已登记，等待审核' : '认领完成');
      try { await onRefresh(); } catch { setMessage('提交成功，刷新失败，请重新加载页面。'); }
    } catch (error) {
      setMessage(formatErrorMessage(error));
    } finally { setBusy(false); }
  }

  return <fieldset disabled={busy || done}>
    <legend>关联未收货的采购单</legend>
    <div className="hc-row">
      <input placeholder="采购单、品名、SKU、编码或厂家" aria-label="搜索采购单" value={search}
        onChange={e => { setSearch(e.target.value); setSelection(''); setDraft({}); }} />
      <select aria-label="选择采购单" value={item?.id || ''} onChange={e => { setSelection(e.target.value); setDraft({}); setMessage(''); }}>
        <option value="">请选择采购单（{candidates.length}）</option>
        {candidates.map(i => <option key={i.id} value={i.id}>
          {sameSku(i.sku) ? '同码 · ' : ''}{i.sku} · {i.productName} · {i.declaredTotalCartonCount} 件 · {i.purchaseRecordId}
        </option>)}
      </select>
    </div>
    {item && <>
      <div>{item.internalCode} · {item.manufacturerName} · {item.purchaseNote}</div>
      <div>实收比申报 {diff > 0 ? '多' : diff < 0 ? '少' : '相差'} {Math.abs(diff)} 件 · 采购共 {total} 个 · 每件 {units} 个 · 尾箱 {item.declaredTailQuantity} 个 · {item.declaredTotalCbm} CBM</div>
      {r.reserved ? <p>审核后按最终去向重新核对分配。</p> : <>
        {approved.map(a => <label key={a.id}>
          {data.loadingBatches.find(b => b.id === a.batch_id)?.containerDate} · {a.batch_id}（{a.approved} 件）产品数量
          <input type="number" min="1" step="1" value={draft[a.id] ?? quantities[a.id]}
            onChange={e => setDraft({ ...draft, [a.id]: e.target.value })} />
        </label>)}
        <p>留仓 {r.remaining} 件，共 {rest} 个。请核对尾箱归属和每柜产品数量。</p>
      </>}
      {warning && <p role="alert">{warning}</p>}
      <button type="button" className="primary" disabled={!!warning} onClick={() => void submit()}>
        {busy ? '提交中…' : r.reserved ? '确认登记意向' : '确认认领'}
      </button>
    </>}
    {message && <p role="status">{message}</p>}
  </fieldset>;
}
