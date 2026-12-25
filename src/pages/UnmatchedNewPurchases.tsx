import { useMemo, useState } from 'react';
import type { PurchaseRecord } from '../types';
import { effectivePurchaseQuantity } from '../utils/purchaseRecords';
import type { SmallStoreBinding } from './SmallStoreListings';

const chinaBuyers = new Set(['伍菊开', '梁潘', '黄柏钧']);
const stages = ['已采购', '海川入库', '海运在途'] as const;
const pageSize = 25;

export function UnmatchedNewPurchases({ records, bindings, verifiedMainPurchases, bindingsReady, refresh }: {
  records: PurchaseRecord[];
  bindings: SmallStoreBinding[];
  verifiedMainPurchases: string[];
  bindingsReady: boolean;
  refresh: () => Promise<void>;
}) {
  const [search, setSearch] = useState('');
  const [date, setDate] = useState('');
  const [market, setMarket] = useState('');
  const [stage, setStage] = useState('');
  const [page, setPage] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const purchases = useMemo(() => {
    const matched = new Set([...verifiedMainPurchases, ...bindings.map((binding) => binding.purchase_id)]);
    const shippedParents = new Set(records
      .filter((record) => record.logisticsSourceRecordId && (record.status === 'in_transit' || record.status === 'arrived'))
      .map((record) => record.logisticsSourceRecordId));

    return records
      .filter((record) => !matched.has(record.id) && /^new[0-9]{5}$/i.test(record.sku) && !record.logisticsSourceRecordId
        && record.status !== 'cancelled' && record.shopName.replace(/\s+/g, '').toLowerCase() !== 'muchbetter')
      .map((record) => {
        const buyer = record.buyerName.normalize('NFKC').replace(/\s+/g, '');
        const shipped = shippedParents.has(record.id) || record.status === 'in_transit' || record.status === 'arrived';
        return {
          record,
          market: buyer ? chinaBuyers.has(buyer) ? '中国' : '南非' : '待确认',
          stage: shipped ? stages[2] : record.poolStatus === 'haichuan_warehouse' ? stages[1] : stages[0],
        };
      })
      .sort((a, b) => b.record.purchaseDate.localeCompare(a.record.purchaseDate) || a.record.sku.localeCompare(b.record.sku));
  }, [records, bindings, verifiedMainPurchases]);

  const term = search.trim().toLowerCase();
  const filtered = purchases.filter((item) => {
    const record = item.record;
    return (!date || record.purchaseDate === date) && (!market || item.market === market)
      && (!stage || item.stage === stage)
      && [record.sku, record.productName, record.englishName, record.buyerName]
        .some((value) => value.toLowerCase().includes(term));
  });
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));

  async function reload() {
    setRefreshing(true);
    setError('');
    try {
      await refresh();
    } catch {
      setError('刷新失败，请重试。');
    } finally {
      setRefreshing(false);
    }
  }

  return <div className="launch-card">
    <h2>待匹配新品</h2>
    <p>{bindingsReady ? '已绑定小店铺 SKU 或已验证大店铺 SKU 的商品已从列表移出。南非到仓数据待接入。' : '绑定数据暂不可用。当前列表仅供核对采购记录。'}</p>
    <div className="launch-filters">
      <input aria-label="搜索入仓码、产品或采购人" placeholder="入仓码、产品或采购人" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} />
      <input aria-label="采购日期" type="date" value={date} onChange={(event) => { setDate(event.target.value); setPage(0); }} />
      <select aria-label="上新方式" value={market} onChange={(event) => { setMarket(event.target.value); setPage(0); }}>
        <option value="">全部上新方式</option>
        {['中国', '南非', '待确认'].map((value) => <option key={value}>{value}</option>)}
      </select>
      <select aria-label="到货进度" value={stage} onChange={(event) => { setStage(event.target.value); setPage(0); }}>
        <option value="">全部到货进度</option>
        {stages.map((value) => <option key={value}>{value}</option>)}
      </select>
      <button type="button" onClick={() => void reload()} disabled={refreshing}>{refreshing ? '刷新中…' : '刷新'}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <p role="status">共 {filtered.length} 条</p>
    {filtered.length > 0 && <>
      <div className="launch-table launch-purchase-table">
        <table>
          <thead><tr>{['入仓码', '产品名称', '采购人', '采购日期', '采购单价', '采购数量', '上新方式', '到货进度'].map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
          <tbody>{filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(({ record, market, stage }) => {
            const lines = record.mixedGroups.flatMap((group) => group.lines);
            const matching = lines.filter((line) => line.sku.trim().toLowerCase() === record.sku.trim().toLowerCase());
            const line = matching.length === 1 ? matching[0] : undefined;
            const unresolved = lines.length > 0 && !line;
            return <tr key={record.id}>
              <td>{record.sku}</td><td>{line?.productName || record.productName || record.englishName || '—'}</td>
              <td>{record.buyerName || '—'}</td><td>{record.purchaseDate || '—'}</td>
              <td>{unresolved ? '待核对' : `¥${(line?.purchasePrice ?? record.purchasePrice).toFixed(2)}`}</td>
              <td>{unresolved ? '待核对' : line?.quantity ?? effectivePurchaseQuantity(record)}</td>
              <td>{market}</td><td>{stage}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {filtered.length > pageSize && <div className="launch-filters">
        <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</button>
        <span>第 {currentPage + 1} / {Math.ceil(filtered.length / pageSize)} 页</span>
        <button type="button" disabled={(currentPage + 1) * pageSize >= filtered.length} onClick={() => setPage(currentPage + 1)}>下一页</button>
      </div>}
    </>}
  </div>;
}
