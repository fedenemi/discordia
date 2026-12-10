import {
  moderationAuditActionLabel,
  useModerationAudit,
  useModerationReports,
  useServerModeration,
  type NamedModerationReport,
} from '@discordia/shared';
import { useState } from 'react';

import { Button, LinkText } from '../../design/primitives';
import { moderationAdapter } from '../../platform/services';
import { Choice, Hint, Notice, Row, type AdminSectionProps } from './adminKit';
import { shortDateTime } from './adminModel';

type Tab = 'bans' | 'reports' | 'audit';

const TABS = [
  { value: 'bans', label: 'Bloqueos' },
  { value: 'reports', label: 'Reportes' },
  { value: 'audit', label: 'Auditoría' },
] as const;

type TabProps = Pick<AdminSectionProps, 'detail' | 'onNavigationChanged'>;

/** Active bans; unblocking asks for confirmation on the row. */
function Bans({ detail, onNavigationChanged }: TabProps) {
  const moderation = useServerModeration(
    detail.id,
    moderationAdapter,
    true,
    onNavigationChanged,
    true,
  );
  const { bans, revoke } = moderation;
  if (!moderation.available)
    return <Hint text="No tenés permiso para ver los bloqueos." />;
  return (
    <>
      <Notice text={bans.error?.message} onRetry={() => void bans.refresh()} />
      <Notice text={revoke.error} />
      {revoke.notice ? <Hint text={revoke.notice} /> : null}
      {bans.loaded && bans.bans.length === 0 ? (
        <Hint text="No hay bloqueos activos." />
      ) : null}
      {bans.bans.map((ban, index) => (
        <Row
          key={ban.id}
          index={index}
          title={ban.displayName ?? 'Usuario'}
          detail={`${shortDateTime(ban.createdAt)}${ban.reason ? ` · ${ban.reason}` : ''}`}>
          {revoke.selected?.id === ban.id ? (
            <>
              <LinkText label="Confirmar" onPress={() => void revoke.submit()} />
              <LinkText label="No" onPress={revoke.cancel} />
            </>
          ) : (
            <LinkText label="Desbloquear" onPress={() => revoke.select(ban)} />
          )}
        </Row>
      ))}
      {bans.nextCursor ? (
        <Button
          variant="ghost"
          label="Ver más"
          busy={bans.loading}
          onPress={() => void bans.loadMore()}
        />
      ) : null}
    </>
  );
}

function reportTitle(report: NamedModerationReport): string {
  const target = report.targetName ?? 'un usuario';
  return report.target.type === 'message' ? `Mensaje de ${target}` : `Usuario ${target}`;
}

type ReportRowProps = {
  report: NamedModerationReport;
  index: number;
  resolution: ReturnType<typeof useModerationReports>['resolution'];
};

function ReportRow({ report, index, resolution }: ReportRowProps) {
  const reporter = report.reporterName ?? 'un miembro';
  return (
    <Row
      index={index}
      title={reportTitle(report)}
      detail={`${report.reason} · por ${reporter} · ${shortDateTime(report.createdAt)}`}>
      {resolution.selected?.id === report.id ? (
        <LinkText label="Cancelar" onPress={resolution.cancel} />
      ) : (
        <>
          <LinkText
            label="Revisado"
            onPress={() => resolution.select(report, 'reviewed')}
          />
          <LinkText
            label="Descartar"
            onPress={() => resolution.select(report, 'dismissed')}
          />
        </>
      )}
    </Row>
  );
}

/** Pending reports; each is closed as reviewed or dismissed, once. */
function Reports({ detail, onNavigationChanged }: TabProps) {
  const reports = useModerationReports(
    detail.id,
    moderationAdapter,
    true,
    true,
    onNavigationChanged,
  );
  const { resolution } = reports;
  if (!reports.available) return <Hint text="No tenés permiso para ver los reportes." />;
  return (
    <>
      <Notice text={reports.error?.message} onRetry={() => void reports.refresh()} />
      <Notice text={resolution.error?.message} />
      {resolution.notice ? <Hint text={resolution.notice} /> : null}
      {resolution.selected ? (
        <Button
          variant="danger"
          label={
            resolution.status === 'reviewed'
              ? 'Confirmar: revisado'
              : 'Confirmar: descartado'
          }
          busy={resolution.busy}
          onPress={() => void resolution.submit()}
        />
      ) : null}
      {reports.loaded && reports.reports.length === 0 ? (
        <Hint text="No hay reportes pendientes." />
      ) : null}
      {reports.reports.map((report, index) => (
        <ReportRow
          key={report.id}
          report={report}
          index={index}
          resolution={resolution}
        />
      ))}
      {reports.nextCursor ? (
        <Button variant="ghost" label="Ver más" onPress={() => void reports.loadMore()} />
      ) : null}
    </>
  );
}

/** Immutable moderation history, newest first. */
function Audit({ detail, onNavigationChanged }: TabProps) {
  const audit = useModerationAudit(
    detail.id,
    moderationAdapter,
    true,
    true,
    onNavigationChanged,
  );
  return (
    <>
      <Notice text={audit.error?.message} onRetry={() => void audit.refresh()} />
      {audit.loaded && audit.entries.length === 0 ? (
        <Hint text="Todavía no hay acciones de moderación." />
      ) : null}
      {audit.entries.map((entry, index) => (
        <Row
          key={entry.id}
          index={index}
          title={moderationAuditActionLabel(entry.action)}
          detail={`${entry.actorName ?? 'Moderador'} → ${entry.targetName ?? 'usuario'} · ${shortDateTime(entry.occurredAt)}`}
        />
      ))}
      {audit.nextCursor ? (
        <Button variant="ghost" label="Ver más" onPress={() => void audit.loadMore()} />
      ) : null}
    </>
  );
}

/**
 * Bans, reports and the audit log. Only the chosen list is mounted, so each
 * one reads from the server when it is opened and nothing is fetched for a tab
 * the moderator never looks at.
 */
export function ModerationSection(props: AdminSectionProps) {
  const [tab, setTab] = useState<Tab>('bans');
  return (
    <>
      <Choice label="Lista" value={tab} options={TABS} onChange={setTab} />
      {tab === 'bans' ? <Bans {...props} /> : null}
      {tab === 'reports' ? <Reports {...props} /> : null}
      {tab === 'audit' ? <Audit {...props} /> : null}
    </>
  );
}
