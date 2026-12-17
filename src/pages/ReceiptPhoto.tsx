import { useEffect, useRef, useState } from 'react';
import './receipt-photos.css';

export function ReceiptPhoto({ source, index, onRemove, onRetry }: {
  source: File | string;
  index: number;
  onRemove?: () => void;
  onRetry?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const label = '第 ' + (index + 1) + ' 张货物照片';
  useEffect(() => {
    setFailed(false);
    if (typeof source === 'string') {
      setUrl(source);
      return;
    }
    const local = URL.createObjectURL(source);
    setUrl(local);
    return () => URL.revokeObjectURL(local);
  }, [source]);

  return <div className="hc-photo">
    <button type="button" className="hc-thumb" aria-label={'放大' + label}
      onClick={() => {
        if (failed) return onRetry?.();
        setOpen(true);
        dialog.current?.showModal();
      }}>
      {failed ? (onRetry ? '重新加载' : '无法预览，请重拍') :
        url && <img loading="lazy" src={url} alt={label} onError={() => setFailed(true)} />}
    </button>
    {onRemove && <button className="hc-remove" type="button" aria-label={'删除' + label} onClick={onRemove}>×</button>}
    <dialog ref={dialog} className="hc-full-photo" aria-label={label}
      onClose={() => setOpen(false)} onClick={() => dialog.current?.close()}>
      <button type="button" aria-label="关闭大图">×</button>
      {open && <img src={url} alt={label} />}
    </dialog>
  </div>;
}
