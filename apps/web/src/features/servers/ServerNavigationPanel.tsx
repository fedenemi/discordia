import { NotificationMutes } from './NotificationMutes';
import {
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type ReactNode,
} from 'react';
import type {
  ServerDetail,
  ServersAdapter,
  ServerUnreadSnapshot,
  VoicePresenceAdapter,
  RefreshSessionHandler,
  useVoicePresence,
} from '@discordia/shared';
import { ResponsiveNavigation } from '../../components/ui/ResponsiveNavigation';
import { SidebarChannels } from './SidebarChannels';
import { ServerBanner } from './ServerBanner';
import { VoiceConnectionIndicator } from '../voice/VoiceConnectionIndicator';

/** Navigation consumes the same authorized snapshot as the active content.
 * It never opens a second server-navigation watch. Contextual actions share
 * the existing forms and versioned mutations. The workspace's presence owner feeds both this list
 * and the selected voice channel's pre-join participant preview.
 */
type Props = {
  departure?: ReactNode;
  administrationActions?: ReactNode;
  search?: ReactNode;
  server: ServerDetail;
  ownAvatarUrl?: string | null;
  adapter: ServersAdapter;
  unread?: ServerUnreadSnapshot;
  selectedChannelId?: string;
  disabled: boolean;
  openChannel: (id: string) => void;
  manage: () => void;
  managementEntry?: Ref<HTMLButtonElement>;
  hidden?: boolean;
  voicePresenceAdapter?: VoicePresenceAdapter;
  voicePresence?: ReturnType<typeof useVoicePresence>;
  refreshSession?: RefreshSessionHandler;
  refresh: () => void;
};

export function ServerNavigationPanel({
  departure,
  administrationActions,
  search,
  server,
  ownAvatarUrl,
  adapter,
  unread,
  selectedChannelId,
  disabled,
  openChannel,
  manage,
  managementEntry,
  hidden,
  voicePresenceAdapter,
  voicePresence,
  refreshSession,
  refresh,
}: Props) {
  const [width, setWidth] = useState(264);
  return (
    <div className="server-channel-sidebar" style={{ width }} hidden={hidden}>
      <ResponsiveNavigation
        className="server-channel-panel"
        label="Canales"
        breakpoint={768}
        routeKey={`${selectedChannelId ?? server.id}:${hidden ? 'management' : 'channels'}`}
        inline={!selectedChannelId}
      >
        <ServerBanner url={server.bannerUrl} />
        {search}
        <NotificationMutes server={server} />
        <SidebarChannels
          key={server.id}
          server={server}
          ownAvatarUrl={ownAvatarUrl}
          adapter={adapter}
          unread={unread}
          disabled={disabled}
          selectedChannelId={selectedChannelId}
          hidden={hidden}
          refresh={refresh}
          openChannel={openChannel}
          voicePresenceAdapter={voicePresenceAdapter}
          voicePresence={voicePresence}
          refreshSession={refreshSession}
        />
        <VoiceConnectionIndicator serverId={server.id} />
        <button
          type="button"
          className="server-panel-manage"
          ref={managementEntry}
          onClick={manage}
        >
          Administrar servidor
        </button>
        {administrationActions}
        {departure}
      </ResponsiveNavigation>
      <SidebarResizeHandle width={width} onResize={setWidth} />
    </div>
  );
}

/** Pointer capture keeps dragging attached to the divider outside its hit area.
 * Width stays local to this mounted sidebar; resizing never remounts channels.
 * Keyboard users can adjust the same bounded range with arrows, Home and End.
 */
function SidebarResizeHandle({
  width,
  onResize,
}: {
  width: number;
  onResize: (width: number) => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const resize = (next: number) =>
    onResize(Math.max(200, Math.min(420, Math.round(next))));
  const finishDrag = () => {
    drag.current = null;
  };
  return (
    <div
      className="server-channel-resize"
      role="separator"
      tabIndex={0}
      aria-label="Ancho de la barra de canales"
      aria-orientation="vertical"
      aria-valuemin={200}
      aria-valuemax={420}
      aria-valuenow={width}
      aria-valuetext={`${width} píxeles`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        drag.current = { x: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.focus();
        event.preventDefault();
      }}
      onPointerMove={(event) => {
        if (drag.current)
          resize(drag.current.width + event.clientX - drag.current.x);
      }}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
      onKeyDown={(event) => resizeWithKeyboard(event, width, resize)}
    />
  );
}

function resizeWithKeyboard(
  event: KeyboardEvent<HTMLDivElement>,
  width: number,
  resize: (next: number) => void,
) {
  const widths: Record<string, number> = {
    ArrowLeft: width - 10,
    ArrowRight: width + 10,
    Home: 200,
    End: 420,
  };
  const next = widths[event.key];
  if (next === undefined) return;
  event.preventDefault();
  resize(next);
}
