import {
  moderationAuditActionLabel,
  useModerationAudit,
  useModerationReports,
  useServerModeration,
  type ModerationAdapter,
  type NamedModerationReport,
} from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';

import { useServices } from '../../../../app/SignedIn';
import { riseIn } from '../../../../design/motion';
import { Button, Segmented, Skeleton } from '../../../../design/primitives';
import type { AdminSectionProps } from '../../ServerSettings';
import { shortDateTime } from './labels';
import {
  ModerationDialogs,
  moderationNotice,
  Retry,
  type Moderation,
} from './MemberActions';
import './people.css';

type Scoped = AdminSectionProps & { adapter: ModerationAdapter };

function Unavailable() {
  return (
    <p className="admin-hint">
      La moderación no está disponible en esta instalación.
    </p>
  );
}

function Bans({ moderation }: { moderation: Moderation }) {
  const { bans } = moderation;
  if (bans.error && !bans.loaded) {
    return (
      <Retry text={bans.error.message} onRetry={() => void bans.refresh()} />
    );
  }
  if (!bans.loaded) return <Skeleton width="60%" />;
  if (bans.bans.length === 0) {
    return <p className="admin-hint">No hay usuarios baneados.</p>;
  }
  return (
    <>
      <ul className="admin-list" aria-label="Baneos activos">
        <AnimatePresence initial={false}>
          {bans.bans.map((ban) => (
            <motion.li
              key={ban.id}
              className="admin-row"
              variants={riseIn}
              initial="hidden"
              animate="visible"
              exit="exit"
              layout
            >
              <span className="admin-row__grow">
                <strong>{ban.displayName ?? 'Usuario'}</strong>
                <small> · {ban.reason ?? 'Sin motivo'}</small>
              </span>
              <small>{shortDateTime(ban.createdAt)}</small>
              <Button
                variant="ghost"
                onClick={() => moderation.revoke.select(ban)}
              >
                Levantar
              </Button>
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
      {bans.nextCursor ? (
        <Button variant="ghost" onClick={() => void bans.loadMore()}>
          Ver más
        </Button>
      ) : null}
    </>
  );
}

function Mutes({ moderation }: { moderation: Moderation }) {
  const muted = moderation.members.members.filter((item) => item.currentMute);
  if (!moderation.members.loaded) return <Skeleton width="60%" />;
  if (muted.length === 0) {
    return <p className="admin-hint">No hay miembros silenciados.</p>;
  }
  return (
    <ul className="admin-list" aria-label="Silencios activos">
      {muted.map((member) => (
        <li key={member.membershipId} className="admin-row">
          <span className="admin-row__grow">
            <strong>{member.displayName ?? 'Miembro'}</strong>
            <small>
              {' '}
              · hasta {shortDateTime(member.currentMute!.expiresAt)}
            </small>
          </span>
          <Button
            variant="ghost"
            onClick={() => moderation.mute.select(member)}
          >
            Quitar silencio
          </Button>
        </li>
      ))}
    </ul>
  );
}

function reportTarget(report: NamedModerationReport): string {
  const who = report.targetName ?? 'un usuario';
  return report.target.type === 'message' ? `Mensaje de ${who}` : who;
}

type Reports = ReturnType<typeof useModerationReports>;

type ReportProps = { report: NamedModerationReport; queue: Reports };

/** The two decisions for a report, each confirmed before it is sent. */
function ReportActions({ report, queue }: ReportProps) {
  const { resolution } = queue;
  const chosen = resolution.selected?.id === report.id;
  return chosen ? (
    <div className="admin-toolbar">
      <span className="admin-hint">
        {resolution.status === 'reviewed'
          ? '¿Marcar como revisado?'
          : '¿Descartar el reporte?'}
      </span>
      <Button busy={resolution.busy} onClick={() => void resolution.submit()}>
        Confirmar
      </Button>
      <Button variant="ghost" onClick={resolution.cancel}>
        Cancelar
      </Button>
      {resolution.error ? (
        <span className="admin-error" role="alert">
          {resolution.error.message}
        </span>
      ) : null}
    </div>
  ) : (
    <div className="admin-toolbar">
      <Button
        variant="ghost"
        disabled={Boolean(resolution.selected)}
        onClick={() => resolution.select(report, 'reviewed')}
      >
        Marcar revisado
      </Button>
      <Button
        variant="ghost"
        disabled={Boolean(resolution.selected)}
        onClick={() => resolution.select(report, 'dismissed')}
      >
        Descartar
      </Button>
    </div>
  );
}

function ReportRow({
  report,
  queue,
}: {
  report: NamedModerationReport;
  queue: Reports;
}) {
  return (
    <motion.li
      className="people-report"
      variants={riseIn}
      initial="hidden"
      animate="visible"
      exit="exit"
      layout
    >
      <strong>{reportTarget(report)}</strong>
      <small>
        Reportado por {report.reporterName ?? 'un miembro'} ·{' '}
        {shortDateTime(report.createdAt)}
      </small>
      <p>{report.reason}</p>
      <ReportActions report={report} queue={queue} />
    </motion.li>
  );
}

function ReportQueue({ server, onRefresh, adapter }: Scoped) {
  const queue = useModerationReports(server.id, adapter, true, true, onRefresh);
  if (!queue.available) {
    return <p className="admin-hint">Los reportes no están disponibles.</p>;
  }
  if (queue.error && !queue.loaded) {
    if (queue.error.code === 'forbidden') {
      return (
        <p className="admin-hint" role="status">
          No tenés permiso para ver los reportes de este servidor.
        </p>
      );
    }
    return (
      <Retry text={queue.error.message} onRetry={() => void queue.refresh()} />
    );
  }
  if (!queue.loaded) return <Skeleton width="60%" />;
  return (
    <>
      {queue.resolution.notice ? (
        <p className="admin-hint" role="status">
          {queue.resolution.notice}
        </p>
      ) : null}
      {queue.reports.length === 0 ? (
        <p className="admin-hint">No hay reportes pendientes.</p>
      ) : null}
      <ul className="admin-list" aria-label="Reportes pendientes">
        <AnimatePresence initial={false}>
          {queue.reports.map((report) => (
            <ReportRow key={report.id} report={report} queue={queue} />
          ))}
        </AnimatePresence>
      </ul>
      {queue.nextCursor ? (
        <Button variant="ghost" onClick={() => void queue.loadMore()}>
          Ver más
        </Button>
      ) : null}
    </>
  );
}

const TABS = [
  { value: 'reports', label: 'Reportes' },
  { value: 'bans', label: 'Baneos' },
  { value: 'mutes', label: 'Silencios' },
] as const;
type Tab = (typeof TABS)[number]['value'];

function ModerationBody(props: Scoped) {
  const [tab, setTab] = useState<Tab>('reports');
  const moderation = useServerModeration(
    props.server.id,
    props.adapter,
    true,
    props.onRefresh,
    tab === 'bans',
  );
  const notice = moderationNotice(moderation);
  return (
    <div className="admin-stack">
      <Segmented label="Vista" value={tab} options={TABS} onChange={setTab} />
      {notice ? (
        <p className="admin-hint" role="status">
          {notice}
        </p>
      ) : null}
      {!moderation.available && tab !== 'reports' ? (
        <p className="admin-error" role="alert">
          No tenés permiso para moderar este servidor.
        </p>
      ) : tab === 'reports' ? (
        <ReportQueue {...props} />
      ) : tab === 'bans' ? (
        <Bans moderation={moderation} />
      ) : (
        <Mutes moderation={moderation} />
      )}
      <ModerationDialogs moderation={moderation} />
    </div>
  );
}

/** Reports waiting for a decision, active bans and active mutes. */
export function ModerationSection(props: AdminSectionProps) {
  const { moderation } = useServices();
  return moderation ? (
    <ModerationBody {...props} adapter={moderation} />
  ) : (
    <Unavailable />
  );
}

function AuditBody({ server, onRefresh, adapter }: Scoped) {
  const audit = useModerationAudit(server.id, adapter, true, true, onRefresh);
  if (audit.error && !audit.loaded) {
    if (audit.error.code === 'forbidden') {
      return (
        <p className="admin-hint" role="status">
          No tenés permiso para ver el registro de auditoría de este servidor.
        </p>
      );
    }
    return (
      <Retry text={audit.error.message} onRetry={() => void audit.refresh()} />
    );
  }
  if (!audit.loaded) return <Skeleton width="60%" />;
  if (audit.entries.length === 0) {
    return <p className="admin-hint">Todavía no hay acciones registradas.</p>;
  }
  return (
    <div className="admin-stack">
      <ul className="admin-list" aria-label="Registro de auditoría">
        {audit.entries.map((entry) => (
          <li key={entry.id} className="admin-row">
            <span className="admin-row__grow">
              <strong>{moderationAuditActionLabel(entry.action)}</strong>
              <small>
                {' '}
                · {entry.actorName ?? 'Moderador'} →{' '}
                {entry.targetName ?? 'Usuario'}
              </small>
            </span>
            <small>{shortDateTime(entry.occurredAt)}</small>
          </li>
        ))}
      </ul>
      {audit.nextCursor ? (
        <Button variant="ghost" onClick={() => void audit.loadMore()}>
          Ver más
        </Button>
      ) : null}
    </div>
  );
}

/** Who moderated whom, newest first, as recorded by the server. */
export function AuditSection(props: AdminSectionProps) {
  const { moderation } = useServices();
  return moderation ? (
    <AuditBody {...props} adapter={moderation} />
  ) : (
    <Unavailable />
  );
}
