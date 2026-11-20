import type { BannerCrop } from '@discordia/shared';
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

import { Button } from '../../../../design/primitives';
import {
  constrainCrop,
  cropPixels,
  cropRectangle,
  initialCrop,
  moveCrop,
  type CropState,
  type ImageSize,
} from './models';
import { bannerCropZoomLimit, bannerRatioBounds } from '@discordia/shared';

/** Fraction of the image moved by one arrow key press. */
const KEY_STEP = 0.02;

const ARROWS: Record<string, readonly [number, number] | undefined> = {
  ArrowLeft: [-KEY_STEP, 0],
  ArrowRight: [KEY_STEP, 0],
  ArrowUp: [0, -KEY_STEP],
  ArrowDown: [0, KEY_STEP],
};

type Drag = { x: number; y: number; width: number; height: number };

type CropperProps = {
  /** Object URL of the chosen image. */
  src: string;
  size: ImageSize;
  onCancel: () => void;
  /** Receives the chosen region in source pixels. */
  onConfirm: (crop: BannerCrop) => void;
};

/** Pointer drag and arrow keys both move the frame through the same model. */
function useFrameMotion(
  size: ImageSize,
  setCrop: (change: (crop: CropState) => CropState) => void,
) {
  const drag = useRef<Drag | undefined>(undefined);
  return {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      const stage = event.currentTarget.parentElement?.getBoundingClientRect();
      if (!stage) return;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      drag.current = {
        x: event.clientX,
        y: event.clientY,
        width: stage.width,
        height: stage.height,
      };
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const start = drag.current;
      if (!start || !start.width || !start.height) return;
      const dx = (event.clientX - start.x) / start.width;
      const dy = (event.clientY - start.y) / start.height;
      drag.current = { ...start, x: event.clientX, y: event.clientY };
      setCrop((current) => moveCrop(size, current, dx, dy));
    },
    onPointerUp() {
      drag.current = undefined;
    },
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      const step = ARROWS[event.key];
      if (!step) return;
      event.preventDefault();
      setCrop((current) => moveCrop(size, current, step[0], step[1]));
    },
  };
}

type SlidersProps = {
  size: ImageSize;
  crop: CropState;
  onChange: (patch: Partial<CropState>) => void;
};

/** Shape and zoom, each limited to what this image allows. */
function Sliders({ size, crop, onChange }: SlidersProps) {
  const bounds = bannerRatioBounds(size.width, size.height);
  const zoomLimit = bannerCropZoomLimit(size.width, size.height, crop.ratio);
  return (
    <div className="cropper__controls">
      <label>
        Proporción ({crop.ratio.toFixed(1)}:1)
        <input
          type="range"
          min={bounds.min}
          max={bounds.max}
          step="0.05"
          value={crop.ratio}
          onChange={(event) => onChange({ ratio: Number(event.target.value) })}
        />
      </label>
      <label>
        Zoom
        <input
          type="range"
          min="1"
          max={Math.max(1, zoomLimit)}
          step="0.05"
          value={crop.zoom}
          disabled={zoomLimit <= 1}
          onChange={(event) => onChange({ zoom: Number(event.target.value) })}
        />
      </label>
    </div>
  );
}

/**
 * Choose which part of an image becomes the banner. The frame can be dragged
 * with the pointer or moved with the arrow keys; shape and zoom have their own
 * sliders, limited to what the shared banner rules allow for this image
 * (between 2:1 and 4:1, never below the minimum output size).
 */
export function BannerCropper(props: CropperProps) {
  const { src, size } = props;
  const [crop, setCrop] = useState<CropState>(() => initialCrop(size));
  const motion = useFrameMotion(size, setCrop);
  const frame = cropRectangle(size, crop);
  return (
    <div className="cropper">
      <div className="cropper__stage">
        <img src={src} alt="" />
        <div
          className="cropper__frame"
          role="slider"
          tabIndex={0}
          aria-label="Zona del banner. Movela con las flechas."
          aria-valuetext={`${Math.round(frame.left)} % horizontal, ${Math.round(frame.top)} % vertical`}
          aria-valuenow={Math.round(frame.left)}
          style={{
            left: `${frame.left}%`,
            top: `${frame.top}%`,
            width: `${frame.width}%`,
            height: `${frame.height}%`,
          }}
          {...motion}
        />
      </div>
      <Sliders
        size={size}
        crop={crop}
        onChange={(patch) =>
          setCrop((current) => constrainCrop(size, { ...current, ...patch }))
        }
      />
      <div className="ui-modal__actions">
        <Button variant="ghost" onClick={props.onCancel}>
          Cancelar
        </Button>
        <Button onClick={() => props.onConfirm(cropPixels(size, crop))}>
          Usar este recorte
        </Button>
      </div>
    </div>
  );
}
