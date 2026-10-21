import { useEffect, useRef, useState } from 'react';
import {
  bannerRatioBounds,
  bannerCropZoomLimit,
  serverBannerCrop,
  type BannerCrop,
} from '@discordia/shared';
import type { PreparedImage } from './settingsImages';
import { useWorkspaceDialog } from '../../components/ui/useWorkspaceDialog';
type Props = {
  source: PreparedImage;
  busy: boolean;
  apply: (crop: BannerCrop) => void;
  cancel: () => void;
};

/** Ratio, zoom and position are presentation inputs; Shared owns pixel bounds. */
function useCropFrame(source: PreparedImage) {
  const { width, height } = source.bitmap;
  const bounds = bannerRatioBounds(width, height);
  const [ratio, setRatio] = useState(bounds.initial);
  const [zoom, setZoom] = useState(1);
  const [x, setX] = useState(0.5);
  const [y, setY] = useState(0.5);
  const move = (dx: number, dy: number) => {
    setX((value) => Math.max(0, Math.min(1, value + dx)));
    setY((value) => Math.max(0, Math.min(1, value + dy)));
  };
  const changeRatio = (value: number) => {
    setRatio(value);
    setZoom(1);
  };
  return {
    crop: serverBannerCrop(width, height, ratio, zoom, x, y),
    bounds,
    ratio,
    changeRatio,
    zoom,
    setZoom,
    move,
    maxZoom: bannerCropZoomLimit(width, height, ratio),
  };
}
type Frame = ReturnType<typeof useCropFrame>;

export function BannerCropEditor({ source, busy, apply, cancel }: Props) {
  const frame = useCropFrame(source);
  const { dialog, heading } = useWorkspaceDialog(true);
  return (
    <dialog
      ref={dialog}
      className="workspace-dialog settings-crop-dialog"
      data-state="open"
      aria-labelledby="crop-heading"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) cancel();
      }}
    >
      <section className="server-settings">
        <h2 id="crop-heading" ref={heading} tabIndex={-1}>
          Recortar banner
        </h2>
        <p>Mové la imagen para elegir el encuadre.</p>
        <CropCanvas source={source} frame={frame} busy={busy} />
        <CropControls frame={frame} busy={busy} />
        <p>
          {frame.crop.width} × {frame.crop.height} píxeles
        </p>
        <div className="server-form-actions">
          <button type="button" disabled={busy} onClick={cancel}>
            Cancelar recorte
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => apply(frame.crop)}
          >
            {busy ? 'Preparando…' : 'Usar recorte'}
          </button>
        </div>
      </section>
    </dialog>
  );
}

function paintCrop(
  canvas: HTMLCanvasElement,
  bitmap: ImageBitmap,
  crop: BannerCrop,
) {
  canvas.width = crop.width;
  canvas.height = crop.height;
  canvas
    .getContext('2d')
    ?.drawImage(
      bitmap,
      crop.originX,
      crop.originY,
      crop.width,
      crop.height,
      0,
      0,
      crop.width,
      crop.height,
    );
}

/** Pointer capture and keyboard arrows change the same normalized position. */
function useCropGestures(frame: Frame, busy: boolean) {
  const drag = useRef<{ x: number; y: number } | undefined>(undefined);
  const finish = () => {
    drag.current = undefined;
  };
  const onKeyDown: React.KeyboardEventHandler = (event) => {
    const directions: Record<string, [number, number]> = {
      ArrowLeft: [-0.05, 0],
      ArrowRight: [0.05, 0],
      ArrowUp: [0, -0.05],
      ArrowDown: [0, 0.05],
    };
    if (!busy && directions[event.key]) {
      event.preventDefault();
      frame.move(...directions[event.key]);
    }
  };
  const onPointerDown: React.PointerEventHandler<HTMLCanvasElement> = (
    event,
  ) => {
    if (busy) return;
    drag.current = { x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove: React.PointerEventHandler = (event) => {
    if (!drag.current || busy) return;
    frame.move(
      (drag.current.x - event.clientX) / 200,
      (drag.current.y - event.clientY) / 200,
    );
    drag.current = { x: event.clientX, y: event.clientY };
  };
  return {
    onKeyDown,
    onPointerDown,
    onPointerMove,
    onPointerUp: finish,
    onPointerCancel: finish,
  };
}

function CropCanvas({
  source,
  frame,
  busy,
}: {
  source: PreparedImage;
  frame: Frame;
  busy: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { crop } = frame;
  const gestures = useCropGestures(frame, busy);
  useEffect(() => {
    if (canvas.current) paintCrop(canvas.current, source.bitmap, crop);
  }, [source, crop]);
  return (
    <canvas
      ref={canvas}
      tabIndex={0}
      role="img"
      aria-label="Vista del recorte. Usá las flechas para moverlo."
      style={{
        width: '100%',
        aspectRatio: `${crop.width}/${crop.height}`,
        touchAction: 'none',
      }}
      {...gestures}
    />
  );
}

function CropControls({ frame, busy }: { frame: Frame; busy: boolean }) {
  const controls = [
    {
      label: `Proporción (${frame.ratio.toFixed(1)}:1)`,
      value: frame.ratio,
      min: frame.bounds.min,
      max: frame.bounds.max,
      step: 0.1,
      change: frame.changeRatio,
    },
    {
      label: 'Acercamiento',
      value: frame.zoom,
      min: 1,
      max: frame.maxZoom,
      step: 0.05,
      change: frame.setZoom,
    },
  ];
  return (
    <>
      {controls.map((control) => (
        <label key={control.label.split(' ')[0]}>
          {control.label}
          <input
            type="range"
            min={control.min}
            max={control.max}
            step={control.step}
            value={control.value}
            disabled={busy}
            onChange={(event) => control.change(Number(event.target.value))}
          />
        </label>
      ))}
    </>
  );
}
