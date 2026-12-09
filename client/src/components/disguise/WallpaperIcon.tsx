import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { errorMessage } from '../../lib/backend';
import { api, pauseLocking, resumeLocking, setDisguise, useApp } from '../../state';
import { IconClose, IconImage } from '../Icons';

interface Box {
  x: number;
  y: number;
  size: number;
}

/**
 * Makes an "invisible" home-screen icon: the owner picks a screenshot of their home screen, covers an
 * empty spot with the square, and that exact piece of wallpaper becomes the app's icon.
 */
export function WallpaperIconSetup({ onClose }: { onClose: () => void }) {
  const demo = useApp((s) => s.demo);
  const [src, setSrc] = useState<string | null>(null);
  const [nat, setNat] = useState({ w: 0, h: 0 });
  const [box, setBox] = useState<Box>({ x: 0, y: 0, size: 0 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);

  useEffect(() => () => {
    if (src) URL.revokeObjectURL(src);
  }, [src]);

  const clamp = (b: Box): Box => {
    const size = Math.round(Math.min(Math.max(b.size, 8), nat.w, nat.h));
    return {
      size,
      x: Math.round(Math.min(Math.max(b.x, 0), nat.w - size)),
      y: Math.round(Math.min(Math.max(b.y, 0), nat.h - size)),
    };
  };

  // Live preview of the icon (rounded, like a launcher shows it).
  useEffect(() => {
    const img = imgRef.current;
    const canvas = previewRef.current;
    if (!img || !canvas || !nat.w || !box.size) return;
    const ctx = canvas.getContext('2d')!;
    const n = canvas.width;
    ctx.clearRect(0, 0, n, n);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(0, 0, n, n, n * 0.23);
    ctx.clip();
    ctx.drawImage(img, box.x, box.y, box.size, box.size, 0, 0, n, n);
    ctx.restore();
  }, [box, nat]);

  const choose = () => {
    pauseLocking();
    fileRef.current?.click();
  };

  const onLoad = () => {
    const img = imgRef.current!;
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    setNat({ w, h });
    const size = Math.round(Math.min(w, h) * 0.2);
    setBox({ x: Math.round((w - size) / 2), y: Math.round((h - size) / 2), size });
  };

  const scale = () => nat.w / (imgRef.current?.clientWidth || 1);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { px: e.clientX, py: e.clientY, x: box.x, y: box.y };
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const k = scale();
    setBox((b) => clamp({ ...b, x: d.x + (e.clientX - d.px) * k, y: d.y + (e.clientY - d.py) * k }));
  };
  const onUp = () => {
    drag.current = null;
  };

  const nudge = (dx: number, dy: number) => {
    const step = Math.max(1, Math.round(scale()));
    setBox((b) => clamp({ ...b, x: b.x + dx * step, y: b.y + dy * step }));
  };

  const resize = (size: number) =>
    setBox((b) => {
      const cx = b.x + b.size / 2;
      const cy = b.y + b.size / 2;
      return clamp({ size, x: cx - size / 2, y: cy - size / 2 });
    });

  const save = async () => {
    const img = imgRef.current;
    if (!img) return;
    setBusy(true);
    setError('');
    const render = (n: number) => {
      const c = document.createElement('canvas');
      c.width = n;
      c.height = n;
      const ctx = c.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, box.x, box.y, box.size, box.size, 0, 0, n, n);
      return c.toDataURL('image/png');
    };
    const big = render(512);
    const small = render(192);
    const base64 = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(',') + 1);
    try {
      const { id } = await api().uploadDisguiseIcon(base64(big), base64(small), '');
      setDisguise({ kind: 'invisible', iconId: id, preview: small });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const minSize = Math.round(Math.min(nat.w, nat.h) * 0.05);
  const maxSize = Math.round(Math.min(nat.w, nat.h) * 0.5);

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet tall" role="dialog" aria-modal="true" aria-label="Invisible icon" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>Invisible icon</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>

        {!src && (
          <>
            <ol className="steps">
              <li>On your phone, go to the home-screen page where you want the app, and leave one spot empty.</li>
              <li>Take a screenshot of that page.</li>
              <li>Choose the screenshot here, then cover the empty spot with the square.</li>
            </ol>
            <button type="button" className="btn primary" onClick={choose}>
              <IconImage size={18} /> Choose screenshot
            </button>
          </>
        )}

        {src && !done && (
          <>
            <p className="muted">Drag the square over the empty spot so it matches exactly. Use the arrows for fine moves.</p>
            <div className="crop-wrap">
              <div className="crop-stage">
                <img ref={imgRef} src={src} onLoad={onLoad} alt="Your home screen" draggable={false} />
                {nat.w > 0 && (
                  <div
                    className="crop-box"
                    style={{
                      left: `${(box.x / nat.w) * 100}%`,
                      top: `${(box.y / nat.h) * 100}%`,
                      width: `${(box.size / nat.w) * 100}%`,
                      height: `${(box.size / nat.h) * 100}%`,
                    }}
                    onPointerDown={onDown}
                    onPointerMove={onMove}
                    onPointerUp={onUp}
                    onPointerCancel={onUp}
                    aria-label="Icon area"
                  />
                )}
              </div>
            </div>
            <div className="crop-controls">
              <canvas ref={previewRef} className="crop-preview" width={112} height={112} aria-label="Icon preview" />
              <div className="crop-adjust">
                <label className="crop-size">
                  Size
                  <input type="range" min={minSize} max={maxSize} value={box.size} onChange={(e) => resize(Number(e.target.value))} />
                </label>
                <div className="nudge" aria-label="Fine move">
                  <button type="button" onClick={() => nudge(0, -1)} aria-label="Up">
                    ↑
                  </button>
                  <button type="button" onClick={() => nudge(-1, 0)} aria-label="Left">
                    ←
                  </button>
                  <button type="button" onClick={() => nudge(1, 0)} aria-label="Right">
                    →
                  </button>
                  <button type="button" onClick={() => nudge(0, 1)} aria-label="Down">
                    ↓
                  </button>
                </div>
              </div>
            </div>
            {error && <div className="form-error">{error}</div>}
            <button type="button" className="btn primary" onClick={() => void save()} disabled={busy || !box.size}>
              {busy ? 'Saving…' : 'Use this as the icon'}
            </button>
            <button type="button" className="btn link" onClick={choose}>
              Choose another screenshot
            </button>
          </>
        )}

        {done && (
          <div className="done-steps">
            <h3>Your icon is ready</h3>
            <ol className="steps">
              <li>If Blink is already on your home screen, remove it.</li>
              <li>Add it again from your browser menu: “Install app” or “Add to Home Screen”.</li>
              <li>Drag the new icon into the exact spot you picked. It has no name and matches your wallpaper, so it blends in.</li>
            </ol>
            {demo && <p className="muted">This demo can't install apps. On your own server, this is the icon your phone gets.</p>}
            <button type="button" className="btn primary" onClick={onClose}>
              Done
            </button>
          </div>
        )}

        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            resumeLocking();
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            setDone(false);
            setNat({ w: 0, h: 0 });
            setSrc(URL.createObjectURL(file));
          }}
        />
      </div>
    </div>
  );
}
