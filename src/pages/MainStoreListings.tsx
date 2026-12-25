import { useEffect, useState, type FormEvent } from 'react';
import { supabase } from '../lib/supabase';
import type { PurchaseRecord } from '../types';
import { canonicalShopName } from '../utils/shops';

const mainStores = ['Bestby', 'Arfast', 'Aicom'];
const pageSize = 25;
type MainListing = {
  id: string; purchase_id: string; store_key: string; sku: string;
  created_by: string; verified_at: string | null;
};

export function MainStoreListings({ records, admin, userId, onVerifiedChange }: {
  records: PurchaseRecord[];
  admin: boolean;
  userId: string;
  onVerifiedChange: () => Promise<void>;
}) {
  const [rows, setRows] = useState<MainListing[]>([]);
  const [code, setCode] = useState('');
  const [store, setStore] = useState('');
  const [page, setPage] = useState(0);
  const [count, setCount] = useState(0);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [queryError, setQueryError] = useState(false);
  const roots = new Map(records.filter((record) => !record.logisticsSourceRecordId).map((record) => [record.id, record]));

  useEffect(() => {
    if (!supabase) return;
    let cancelled = false;
    const client = supabase;
    setLoading(true);
    void (async () => {
      const result = await client.from('new_product_main_store_listings')
        .select('id,purchase_id,store_key,sku,created_by,verified_at', { count: 'exact' })
        .is('revoked_at', null).order('created_at', { ascending: false }).order('id')
        .range(page * pageSize, (page + 1) * pageSize - 1);
      if (cancelled) return;
      const total = result.count ?? 0;
      const lastPage = Math.max(0, Math.ceil(total / pageSize) - 1);
      if (!result.error && page > lastPage) {
        setPage(lastPage);
        return;
      }
      setRows(result.data ?? []);
      setCount(total);
      setQueryError(Boolean(result.error));
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [page, revision]);

  function findPurchase(value: string) {
    const inboundCode = value.trim().toLowerCase();
    if (!/^new[0-9]{5}$/.test(inboundCode)) return undefined;
    return records.find((record) => record.sku.toLowerCase() === inboundCode && !record.logisticsSourceRecordId && record.status !== 'cancelled');
  }

  function changeCode(value: string) {
    setCode(value);
    const shop = canonicalShopName(findPurchase(value)?.shopName ?? '');
    setStore(mainStores.includes(shop) ? shop.toLowerCase() : '');
  }

  async function verify(id: string) {
    if (!supabase) return;
    const { data } = await supabase.auth.getSession();
    if (!data.session) throw new Error('请重新登录后核对。');
    const query = new URLSearchParams({ mode: 'verify-main-store-offer', listing: id });
    const response = await fetch(`/api/sync-new-skus?${query}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${data.session.access_token}`, Accept: 'application/json' },
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || typeof result?.verified !== 'boolean') {
      throw new Error(result?.error || '核对接口不可用，记录仍保留为待验证。');
    }
    setNotice(result.verified ? '已在对应大店铺核实 SKU。' : 'Takealot 暂未查到该店铺的 SKU，记录已保存为待验证。');
  }

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '操作未完成，请重试。');
    } finally {
      setRevision((value) => value + 1);
      setBusy(false);
      await onVerifiedChange();
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || busy) return;
    const client = supabase;
    const form = event.currentTarget;
    const purchase = findPurchase(code);
    const sku = String(new FormData(form).get('sku') ?? '').trim();
    if (!purchase || !mainStores.some((name) => name.toLowerCase() === store) || !sku || sku.length > 160) {
      setError('请填写有效入仓码、目标大店铺和 SKU。');
      return;
    }
    void run(async () => {
      const result = await client.from('new_product_main_store_listings')
        .insert({ purchase_id: purchase.id, store_key: store, sku }).select('id').single();
      if (result.error) throw new Error(result.error.code === '23505'
        ? '该入仓码已有大店记录，或该店铺 SKU 已绑定。'
        : result.error.message);
      form.reset();
      setCode('');
      setStore('');
      setPage(0);
      await verify(result.data.id);
    });
  }

  return <div className="launch-card">
    <h2>大店铺上新</h2>
    <form onSubmit={add} className="launch-filters">
      <input aria-label="入仓码" placeholder="入仓码" value={code} onChange={(event) => changeCode(event.target.value)} required />
      <select aria-label="目标大店铺" value={store} onChange={(event) => setStore(event.target.value)} required>
        <option value="">选择大店铺</option>
        {mainStores.map((name) => <option key={name} value={name.toLowerCase()}>{name}</option>)}
      </select>
      <input name="sku" aria-label="大店铺 SKU" placeholder="大店铺 SKU" maxLength={160} required />
      <button type="submit" disabled={busy || loading || queryError}>登记并验证</button>
    </form>
    {loading && <p role="status">加载中…</p>}
    {queryError && <p role="alert">大店铺上新数据不可用，请核对数据库迁移状态。</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!loading && !queryError && <p role="status">共 {count} 条</p>}
    {rows.length > 0 && <div className="launch-table launch-purchase-table"><table>
      <thead><tr>{['入仓码', '大店铺 SKU', '大店铺', '采购人', '核对状态', '操作'].map((heading) => <th scope="col" key={heading}>{heading}</th>)}</tr></thead>
      <tbody>{rows.map((row) => <tr key={row.id}>
        <td>{roots.get(row.purchase_id)?.sku || '—'}</td>
        <td>{row.sku}</td><td>{mainStores.find((name) => name.toLowerCase() === row.store_key)}</td>
        <td>{roots.get(row.purchase_id)?.buyerName || '—'}</td>
        <td>{row.verified_at ? '已验证' : '待验证'}</td>
        <td>
          {!row.verified_at && <button type="button" disabled={busy} onClick={() => void run(() => verify(row.id))}>重新验证</button>}
          {(admin || row.created_by === userId) && <button type="button" disabled={busy} onClick={() => {
            void run(async () => {
              const result = await supabase?.rpc('revoke_new_product_main_store_listing', { listing_id: row.id });
              if (result?.error) throw new Error(result.error.message);
              setNotice('已解除关联，历史记录已保留。');
            });
          }}>解除关联</button>}
        </td>
      </tr>)}</tbody>
    </table></div>}
    {count > pageSize && <div className="launch-filters">
      <button type="button" disabled={loading || page === 0} onClick={() => setPage(page - 1)}>上一页</button>
      <button type="button" disabled={loading || (page + 1) * pageSize >= count} onClick={() => setPage(page + 1)}>下一页</button>
    </div>}
  </div>;
}
