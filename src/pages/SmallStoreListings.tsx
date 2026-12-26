import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { supabase } from '../lib/supabase';
import type { PurchaseRecord } from '../types';
import { CANONICAL_SHOP_NAMES } from '../utils/shops';
import { newProductLogisticsStatus, newProductPurchaseFields, shippedNewProductParents } from '../utils/newProductPurchase';

export type SmallStoreBinding = { id: string; purchase_id: string; offer_id: string; bound_by: string };
type Offer = { id: string; store_key: string; sku: string; product_name: string | null; offer_created_at: string | null; image_url: string | null };
type SyncResult = { store: string; eligible?: number; missingCreatedAt?: number; error?: string };
const smallStores = CANONICAL_SHOP_NAMES.filter((name) => ['megavalue', 'keepfit', 'patpaw', 'lifon'].includes(name.toLowerCase()));
const pageSize = 25;

export function SmallStoreListings({ records, bindings, bindingError, reloadBindings, userId, admin }: {
  records: PurchaseRecord[];
  bindings: SmallStoreBinding[];
  bindingError: string;
  reloadBindings: () => Promise<void>;
  userId: string;
  admin: boolean;
}) {
  const [offers, setOffers] = useState<Offer[]>([]);
  const [store, setStore] = useState('');
  const [sku, setSku] = useState('');
  const [page, setPage] = useState(0);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [queryError, setQueryError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState('');
  const [syncResults, setSyncResults] = useState<SyncResult[]>([]);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const byOffer = new Map(bindings.map((binding) => [binding.offer_id, binding]));
  const byPurchase = new Map(records.map((record) => [record.id, record]));
  const shippedParents = useMemo(() => shippedNewProductParents(records), [records]);

  useEffect(() => {
    if (!supabase) return;
    let cancelled = false;
    const client = supabase;
    setLoading(true);
    setQueryError('');
    async function load() {
      let query = client.from('new_product_small_store_offers')
        .select('id,store_key,sku,product_name,offer_created_at,image_url', { count: 'exact' })
        .eq('is_not_buyable', true);
      if (store) query = query.eq('store_key', store);
      if (sku.trim()) query = query.eq('sku', sku.trim());
      const result = await query.order('store_key').order('sku').range(page * pageSize, (page + 1) * pageSize - 1);
      if (cancelled) return;
      setOffers(result.data ?? []);
      setCount(result.count ?? 0);
      setQueryError(result.error?.message ?? '');
      setLoading(false);
    }
    void load();
    return () => { cancelled = true; };
  }, [store, sku, page, refreshVersion]);

  async function syncOffers() {
    if (!supabase || syncing || !admin) return;
    setSyncing(true);
    setError('');
    setSyncResults([]);
    setSyncProgress('正在验证登录状态…');
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session) {
        setError('请重新登录后再同步。');
        return;
      }
      for (const name of smallStores) {
        setSyncProgress(`正在同步 ${name}…`);
        let result: SyncResult;
        try {
          const query = new URLSearchParams({ mode: 'small-store-offers', store: name });
          const response = await fetch(`/api/sync-new-skus?${query}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${data.session.access_token}`, Accept: 'application/json' },
          });
          const payload = await response.json().catch(() => null);
          result = payload?.stores?.[0] ?? { store: name, error: payload?.error || '同步接口不可用。' };
          if (response.status === 401 || response.status === 403 || response.status === 503) {
            setError(result.error || '无法验证同步权限。');
            break;
          }
        } catch {
          result = { store: name, error: '连接失败，请重试。' };
        }
        setSyncResults((previous) => [...previous, result]);
      }
    } catch {
      setError('无法读取登录状态，请重新登录后重试。');
    } finally {
      setSyncProgress('');
      setSyncing(false);
      setRefreshVersion((version) => version + 1);
    }
  }

  async function bind(event: FormEvent<HTMLFormElement>, offerId: string) {
    event.preventDefault();
    if (!supabase || busy) return;
    const code = String(new FormData(event.currentTarget).get('inboundCode') ?? '').trim().toLowerCase();
    const purchase = records.find((record) => record.sku.toLowerCase() === code && !record.logisticsSourceRecordId && record.status !== 'cancelled');
    if (!/^new[0-9]{5}$/.test(code) || !purchase) {
      setError('找不到可绑定的新品入仓码。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await supabase.from('new_product_small_store_bindings').insert({ purchase_id: purchase.id, offer_id: offerId });
      if (result.error) setError(result.error.code === '23505' ? '该店铺 SKU 已绑定，请刷新后核对。' : result.error.message);
      else setEditing(null);
      await reloadBindings();
    } finally {
      setBusy(false);
    }
  }

  async function revoke(binding: SmallStoreBinding) {
    if (!supabase || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await supabase.rpc('revoke_new_product_small_store_binding', { binding_id: binding.id });
      if (result.error) setError(result.error.message);
      await reloadBindings();
    } finally {
      setBusy(false);
    }
  }

  return <div className="launch-card">
    <h2>小店铺新品</h2>
    <div className="launch-filters">
      <select aria-label="小店铺" value={store} onChange={(event) => { setStore(event.target.value); setPage(0); }}>
        <option value="">全部小店铺</option>
        {smallStores.map((name) => <option key={name} value={name.toLowerCase()}>{name}</option>)}
      </select>
      <input aria-label="SKU" placeholder="输入完整 SKU" value={sku} onChange={(event) => { setSku(event.target.value); setPage(0); }} />
      {admin && <button type="button" className="launch-save" onClick={() => void syncOffers()} disabled={syncing}>
        {syncing ? '同步中…' : '同步新品'}
      </button>}
    </div>
    {syncing && <p role="status">{syncProgress}</p>}
    {syncResults.length > 0 && <ul aria-label="店铺同步结果" aria-live="polite">
      {syncResults.map((result) => <li key={result.store}>
        {result.store}：{result.error
          ? `同步失败，${result.error}`
          : `同步成功，本次处理 ${result.eligible ?? 0} 条${result.missingCreatedAt ? `，跳过 ${result.missingCreatedAt} 条缺少创建日期的商品` : ''}`}
      </li>)}
    </ul>}
    {loading && <p role="status">加载中…</p>}
    {queryError && <p role="alert">小店铺商品数据不可用。请核对数据库迁移状态。</p>}
    {bindingError && !queryError && <p role="alert">无法读取绑定，请刷新后重试。</p>}
    {error && <p role="alert">{error}</p>}
    {!loading && !queryError && <p role="status">共 {count} 条{count === 0 && '，暂无同步商品'}</p>}
    {!loading && offers.length > 0 && <div className="launch-table launch-purchase-table"><table>
      <thead><tr>{['主图', '店铺', 'SKU', '产品名称', '上新日期', '入仓码', '采购单价', '采购数量', '物流状态', '操作'].map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
      <tbody>{offers.map((offer) => {
        const binding = byOffer.get(offer.id);
        const purchase = binding && byPurchase.get(binding.purchase_id);
        const fields = purchase && newProductPurchaseFields(purchase);
        const imageUrl = [offer.image_url, purchase?.imageUrl].find((url) => url && /^https?:\/\//i.test(url));
        return <tr key={offer.id}>
          <td>{imageUrl ? <a className="launch-thumbnail launch-offer-thumbnail" href={imageUrl} target="_blank" rel="noreferrer" aria-label={`查看 ${offer.sku} 主图`}>
            <img src={imageUrl} alt={offer.product_name || offer.sku} loading="lazy" referrerPolicy="no-referrer" />
          </a> : '—'}</td>
          <td>{smallStores.find((name) => name.toLowerCase() === offer.store_key)}</td>
          <td>{offer.sku}</td><td>{offer.product_name || '—'}</td>
          <td>{offer.offer_created_at ? new Date(offer.offer_created_at).toLocaleDateString('zh-CN', { timeZone: 'Africa/Johannesburg' }) : '—'}</td>
          <td>{binding ? purchase?.sku || '已绑定' : '—'}</td>
          <td>{fields?.price ?? '—'}</td>
          <td>{fields?.quantity ?? '—'}</td>
          <td>{purchase ? newProductLogisticsStatus(purchase, shippedParents) : '—'}</td>
          <td>{binding
            ? (admin || binding.bound_by === userId) && <button type="button" disabled={busy || Boolean(bindingError)} onClick={() => void revoke(binding)}>解除绑定</button>
            : editing === offer.id
              ? <form onSubmit={(event) => void bind(event, offer.id)} className="launch-filters">
                <input aria-label="入仓码" name="inboundCode" placeholder="new00001" autoFocus required />
                <button type="submit" disabled={busy || Boolean(bindingError)}>保存绑定</button>
                <button type="button" disabled={busy} onClick={() => { setEditing(null); setError(''); }}>取消</button>
              </form>
              : <button type="button" disabled={busy || Boolean(bindingError)} onClick={() => { setEditing(offer.id); setError(''); }}>绑定入仓码</button>}
          </td>
        </tr>;
      })}</tbody>
    </table></div>}
    {count > pageSize && <div className="launch-filters">
      <button type="button" disabled={loading || page === 0} onClick={() => setPage(page - 1)}>上一页</button>
      <button type="button" disabled={loading || (page + 1) * pageSize >= count} onClick={() => setPage(page + 1)}>下一页</button>
    </div>}
  </div>;
}
