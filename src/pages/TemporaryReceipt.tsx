import { ReceiptPhoto } from './ReceiptPhoto';
import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { formatErrorMessage } from '../utils/errors';

export function TemporaryReceipt({ barcode, existing, onSaved }: {
  barcode: string; existing: number; onSaved: () => Promise<void>;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const album = useRef<HTMLInputElement>(null);
  const [cartons, setCartons] = useState('1');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [id] = useState(() => 'tmp-' + crypto.randomUUID());
  const paths = useRef(new Map<File, string>());
  const saving = useRef(false);
  const [sent, setSent] = useState(false);

  const [checked, setChecked] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    async function check() {
      if (!supabase) throw new Error('未连接数据库');
      const { data, error } = await supabase.rpc('hc_can_receive', { p_barcode: barcode });
      if (error) throw error;
      if (!data) throw new Error('请刷新待入仓清单，已有匹配记录或当前账号无暂收权限。');
      if (active) setChecked(true);
    }
    void check().catch(err => { if (active) setMessage(formatErrorMessage(err)); });
    return () => { active = false; };
  }, [barcode, retry]);
  if (!checked) return <p role="status">{message || '正在核对最新入仓清单…'}
    {message && <button type="button" onClick={() => { setMessage(''); setRetry(n => n+1); }}>重试查询</button>}
  </p>;

  function addPhotos(event: React.ChangeEvent<HTMLInputElement>) {
    const next = Array.from(event.target.files ?? []);
    event.target.value = '';
    const valid = next.filter(file => ['image/jpeg','image/webp','image/png'].includes(file.type) && file.size <= 12 * 1024 * 1024);
    setMessage(valid.length === next.length ? '' : '部分照片未添加，请选择不超过 12 MB 的 JPG、PNG 或 WebP 照片。');
    setFiles(old => [...old, ...valid]);
  }

  async function save() {
    if (!supabase || saving.current) return;
    const n = Number(cartons);
    if (!Number.isSafeInteger(n) || n < 1) return setMessage('实收件数必须是正整数。');
    if (!sent && !window.confirm((existing ? '该条码已有 ' + existing + ' 条暂收记录，请勿重复登记。\n' : '') +
        barcode + ' 实收 ' + n + ' 件，确认单独暂收？')) return;
    saving.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (!sent) {
        const { data, error } = await supabase.auth.getUser();
        if (error || !data.user) throw error || new Error('请重新登录');
        for (const file of files) {
          if (paths.current.has(file)) continue;
          if (!['image/jpeg','image/webp','image/png'].includes(file.type) || file.size > 12 * 1024 * 1024) {
            throw new Error('请使用不超过 12 MB 的 JPG、PNG 或 WebP 照片。');
          }
          const path = data.user.id + '/' + id + '/' + crypto.randomUUID() + '.' + file.type.split('/')[1];
          const upload = await supabase.storage.from('hc-photos').upload(path, file);
          if (upload.error) throw upload.error;
          paths.current.set(file, path);
        }
        const result = await supabase.rpc('hc_receive', {
          p_id: id, p_barcode: barcode, p_cartons: n, p_note: note.trim(),
          p_photos: files.map(file => paths.current.get(file)),
        });
        if (result.error) throw result.error;
        setSent(true);
      }
      await onSaved();
    } catch (err) {
      setMessage(formatErrorMessage(err));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return <div className="mobile-record-card">
    <h3>未匹配到采购单 · 先行入仓</h3>
    <strong>条码 {barcode}</strong>
    {existing > 0 && <p className="inline-error">已有 {existing} 条同码暂收记录，请核对是否重复到货。</p>}
    <fieldset className="record-form hc-receipt-form" disabled={busy || sent}>
      <label>实收件数<input type="number" min="1" step="1" value={cartons} onChange={e => setCartons(e.target.value)} /></label>
      <input hidden ref={camera} type="file" aria-label="现场拍照" accept="image/*" capture="environment" onChange={addPhotos} />
      <input hidden ref={album} type="file" aria-label="从相册多选" accept="image/jpeg,image/png,image/webp" multiple onChange={addPhotos} />
      <div className="hc-photo-heading"><strong>货物照片（{files.length} 张）</strong>
        <button type="button" onClick={() => album.current?.click()}>从相册选择</button>
      </div>
      <div className="hc-photo-grid">
        {files.map((file,i) => <ReceiptPhoto key={i} source={file} index={i}
          onRemove={() => setFiles(old => old.filter((_,j) => j !== i))} />)}
        <button className="hc-camera" type="button" onClick={() => camera.current?.click()}>
          <span aria-hidden="true">＋</span>{files.length ? '继续拍照' : '现场拍照'}
        </button>
      </div>
      <small>选填，可拍外箱、商品或面单。点击照片放大查看。</small>
      <label>备注（选填）<input value={note} onChange={e => setNote(e.target.value)} /></label>
    </fieldset>
    {message && <p role="alert">{message}</p>}
    <button type="button" className="primary" disabled={busy} onClick={() => void save()}>{busy ? '处理中…' : sent ? '已暂收，重试刷新' : '确认暂收入仓'}</button>
  </div>;
}
