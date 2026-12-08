import { useState } from 'react';
import * as XLSX from 'xlsx';
import type { SkuItem } from '../types';
import { clearanceNotes } from '../utils/clearance';
export function ClearanceImport({ items, save }: { items: SkuItem[]; save: (item: SkuItem) => Promise<unknown> }) {
  const [shop, setShop] = useState('Bestby');
  const [preview, setPreview] = useState<{ matched: SkuItem[]; missing: string[]; duplicate: string[] } | null>(null);
  const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false);
  const key = (v: string) => v.trim().replace(/\s+/g, '').toUpperCase();
  async function read(file: File) {
    try {
      const workbook = XLSX.read(await file.arrayBuffer());
      const rows = XLSX.utils.sheet_to_json<string[]>(workbook.Sheets[workbook.SheetNames[0]], { header: 1, raw: false });
      const header = rows.findIndex(row => row.some(cell => key(String(cell)) === 'SKU'));
      if (header < 0) throw Error('清单需要 SKU 列');
      const column = rows[header].findIndex(cell => key(String(cell)) === 'SKU');
      const codes = rows.slice(header + 1).map(row => key(String(row[column] ?? ''))).filter(Boolean);
      const matched: SkuItem[] = [], missing: string[] = [], duplicate: string[] = [];
      for (const sku of new Set(codes)) {
        const found = items.filter(item => key(item.shopName) === key(shop) && key(item.sku) === sku);
        if (found.length === 1) matched.push(found[0]); else if (!found.length) missing.push(sku); else duplicate.push(sku);
      }
      setPreview({ matched, missing, duplicate }); setMessage('');
    } catch (error) { setPreview(null); setMessage(String(error)); }
  }
  async function confirm() {
    if (!preview || busy) return;
    setBusy(true); let count = 0;
    try {
      for (const item of preview.matched) { await save({ ...item, notes: clearanceNotes(item.notes, true), updatedAt: new Date().toISOString() }); count++; }
      setMessage('已标记 ' + count + ' 个清仓不补货商品'); setPreview(null);
    } catch (error) { setMessage('已保存 ' + count + ' 个，其余可重试：' + String(error)); }
    finally { setBusy(false); }
  }
  return <section className="panel"><h3>清仓不补货清单</h3><p>按店铺＋SKU匹配；现有库存、在途和订单继续保留。</p>
    <label>店铺<input disabled={busy} value={shop} onChange={e => { setShop(e.target.value); setPreview(null); }} /></label>
    <label>导入清仓清单<input disabled={busy} type="file" accept=".xls,.xlsx,.csv" onChange={e => { const f=e.target.files?.[0]; if(f) void read(f); e.target.value=''; }} /></label>
    {preview && <div><p>匹配成功 {preview.matched.length}；未找到 {preview.missing.length}；资料库重复 {preview.duplicate.length}</p><details><summary>查看匹配结果</summary><p>匹配：{preview.matched.map(i=>i.sku).join('、')}</p><p>未找到：{preview.missing.join('、')}</p><p>重复（跳过）：{preview.duplicate.join('、')}</p></details><button disabled={busy || !preview.matched.length} onClick={() => void confirm()}>{busy ? '保存中...' : '确认标记匹配商品'}</button></div>}
    {message && <p>{message}</p>}
  </section>;
}
