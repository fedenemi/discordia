import { useState } from 'react';
import { Image, Text, View } from 'react-native';
import {
  bannerRatioBounds,
  bannerCropZoomLimit,
  serverBannerCrop,
  type BannerCrop,
} from '@discordia/shared';
import type { NativePreparedImage } from '../../core/mobileSettingsImages';
import { Sheet } from '../../components/ui/Sheet';
import { ServerButton } from './ServerControls';
import { admin } from './AdministrationUI';
type Props = {
  source: NativePreparedImage;
  busy: boolean;
  apply: (crop: BannerCrop) => void;
  cancel: () => void;
};

function useCropFrame(source: NativePreparedImage) {
  const { width, height } = source;
  const bounds = bannerRatioBounds(width, height);
  const [ratio, setRatio] = useState(bounds.initial);
  const [zoom, setZoom] = useState(1);
  const [x, setX] = useState(0.5);
  const [y, setY] = useState(0.5);
  const changeRatio = (value: number) => {
    setRatio(Math.max(bounds.min, Math.min(value, bounds.max)));
    setZoom(1);
  };
  const move = (dx: number, dy: number) => {
    setX(value => Math.max(0, Math.min(1, value + dx)));
    setY(value => Math.max(0, Math.min(1, value + dy)));
  };
  return {
    crop: serverBannerCrop(width, height, ratio, zoom, x, y),
    ratio,
    changeRatio,
    bounds,
    zoom,
    setZoom,
    x,
    y,
    move,
    maxZoom: bannerCropZoomLimit(width, height, ratio),
  };
}
type Frame = ReturnType<typeof useCropFrame>;

/** Accessible directional controls and touch panning select the same source
 * rectangle. Crop output is deferred to the fenced native resource owner.
 */
export function BannerCropEditor({ source, busy, apply, cancel }: Props) {
  const frame = useCropFrame(source);
  return (
    <Sheet title="Recortar banner" locked={busy} close={cancel}>
      <CropPreview source={source} frame={frame} busy={busy} />
      <Text style={admin.muted}>
        Proporción {frame.ratio.toFixed(1)}:1 · {frame.crop.width} × {frame.crop.height}{' '}
        píxeles
      </Text>
      <CropRatioControls frame={frame} busy={busy} />
      <CropPositionControls frame={frame} busy={busy} />
      <View style={admin.wrap}>
        <ServerButton title="Cancelar recorte" disabled={busy} onPress={cancel} />
        <ServerButton
          title={busy ? 'Preparando…' : 'Usar recorte'}
          disabled={busy}
          primary
          onPress={() => apply(frame.crop)}
        />
      </View>
    </Sheet>
  );
}

function CropPreview({
  source,
  frame,
  busy,
}: {
  source: NativePreparedImage;
  frame: Frame;
  busy: boolean;
}) {
  const [viewport, setViewport] = useState(280);
  const [lastTouch, setLastTouch] = useState<{ x: number; y: number }>();
  const { crop } = frame;
  const scale = viewport / crop.width;
  return (
    <View
      onLayout={event => setViewport(event.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => !busy}
      onResponderGrant={event =>
        setLastTouch({ x: event.nativeEvent.pageX, y: event.nativeEvent.pageY })
      }
      onResponderMove={event => {
        if (!lastTouch || busy) return;
        frame.move(
          (lastTouch.x - event.nativeEvent.pageX) / 200,
          (lastTouch.y - event.nativeEvent.pageY) / 200,
        );
        setLastTouch({ x: event.nativeEvent.pageX, y: event.nativeEvent.pageY });
      }}
      onResponderRelease={() => setLastTouch(undefined)}
      onResponderTerminate={() => setLastTouch(undefined)}
      style={{
        width: '100%',
        aspectRatio: crop.width / crop.height,
        overflow: 'hidden',
      }}>
      <Image
        source={{ uri: source.upload.kind === 'native' ? source.upload.uri : '' }}
        accessible={false}
        style={{
          position: 'absolute',
          width: source.width * scale,
          height: source.height * scale,
          left: -crop.originX * scale,
          top: -crop.originY * scale,
        }}
      />
    </View>
  );
}

function CropRatioControls({ frame, busy }: { frame: Frame; busy: boolean }) {
  const controls = [
    {
      title: 'Menor proporción',
      disabled: frame.ratio <= frame.bounds.min,
      press: () => frame.changeRatio(frame.ratio - 0.1),
    },
    {
      title: 'Mayor proporción',
      disabled: frame.ratio >= frame.bounds.max,
      press: () => frame.changeRatio(frame.ratio + 0.1),
    },
    {
      title: 'Alejar',
      disabled: frame.zoom <= 1,
      press: () => frame.setZoom(Math.max(1, frame.zoom - 0.1)),
    },
    {
      title: 'Acercar',
      disabled: frame.zoom >= frame.maxZoom,
      press: () => frame.setZoom(Math.min(frame.maxZoom, frame.zoom + 0.1)),
    },
  ];
  return (
    <View style={admin.wrap}>
      {controls.map(control => (
        <ServerButton
          key={control.title}
          title={control.title}
          disabled={busy || control.disabled}
          onPress={control.press}
        />
      ))}
    </View>
  );
}

function CropPositionControls({ frame, busy }: { frame: Frame; busy: boolean }) {
  const controls = [
    { title: 'Mover a la izquierda', disabled: frame.x <= 0, dx: -0.1, dy: 0 },
    { title: 'Mover a la derecha', disabled: frame.x >= 1, dx: 0.1, dy: 0 },
    { title: 'Mover arriba', disabled: frame.y <= 0, dx: 0, dy: -0.1 },
    { title: 'Mover abajo', disabled: frame.y >= 1, dx: 0, dy: 0.1 },
  ];
  return (
    <View style={admin.wrap}>
      {controls.map(control => (
        <ServerButton
          key={control.title}
          title={control.title}
          disabled={busy || control.disabled}
          onPress={() => frame.move(control.dx, control.dy)}
        />
      ))}
    </View>
  );
}
