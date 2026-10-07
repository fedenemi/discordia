import { useEffect, useState } from 'react';
import {
  createServerRequestId,
  ServerError,
  serverErrorMessage,
  type ModeratableMember,
  type ServersAdapter,
} from '@discordia/shared';

type PendingMute = Readonly<{
  member: ModeratableMember;
  requestId: string;
  expiresAt: string;
}>;

/** Keep the browser affordance useful while Servers remains the authorization authority. */
export function ModerationPanel({
  serverId,
  adapter,
}: {
  serverId: string;
  adapter: ServersAdapter;
}) {
  const [members, setMembers] = useState<readonly ModeratableMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [duration, setDuration] = useState('15');
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingMute | null>(null);

  async function load(cursor: string | null = null, preserveError = false) {
    setLoading(true);
    if (!preserveError) setError('');
    try {
      if (!adapter.listModeratableMembers)
        throw new Error('Moderation unavailable');
      const page = await adapter.listModeratableMembers(serverId, cursor);
      setMembers((current) =>
        cursor
          ? [
              ...current,
              ...page.members.filter(
                (member) =>
                  !current.some(
                    (existing) => existing.membershipId === member.membershipId,
                  ),
              ),
            ]
          : page.members,
      );
      setNextCursor(page.nextCursor);
      if (!cursor) {
        setSelected((current) =>
          page.members.some((member) => member.membershipId === current)
            ? current
            : page.members[0]?.membershipId || '',
        );
      }
    } catch {
      setError('No pudimos cargar los miembros.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        if (!adapter.listModeratableMembers)
          throw new Error('Moderation unavailable');
        const page = await adapter.listModeratableMembers(serverId);
        if (!active) return;
        setMembers(page.members);
        setNextCursor(page.nextCursor);
        setSelected(page.members[0]?.membershipId || '');
      } catch {
        if (active) setError('No pudimos cargar los miembros.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [adapter, serverId]);

  const member = members.find((item) => item.membershipId === selected);
  async function apply(retry = false) {
    const minutes = Number(duration);
    if (!retry && (!Number.isFinite(minutes) || minutes <= 0 || !member)) {
      setError('Ingresá una duración mayor que cero.');
      return;
    }
    const next = retry
      ? pending
      : {
          member: member!,
          requestId: createServerRequestId(),
          expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
        };
    if (!next) return;
    setPending(next);
    setBusy(true);
    setError('');
    try {
      if (!adapter.applyMemberMute) throw new Error('Moderation unavailable');
      const mute = await adapter.applyMemberMute(
        serverId,
        next.member.membershipId,
        { requestId: next.requestId, expiresAt: next.expiresAt },
      );
      setMembers((items) =>
        items.map((item) =>
          item.membershipId === next.member.membershipId
            ? { ...item, currentMute: mute }
            : item,
        ),
      );
      setPending(null);
    } catch (failure) {
      const uncertain =
        !(failure instanceof ServerError) || failure.outcomeUncertain;
      setError(
        failure instanceof ServerError
          ? failure.message
          : 'No pudimos confirmar el resultado del mute.',
      );
      if (!uncertain) {
        setPending(null);
        await load(null, true);
      }
    } finally {
      setBusy(false);
    }
  }
  async function revoke(target: ModeratableMember) {
    if (!target.currentMute) return;
    setBusy(true);
    setError('');
    try {
      if (!adapter.revokeMemberMute) throw new Error('Moderation unavailable');
      await adapter.revokeMemberMute(
        serverId,
        target.membershipId,
        target.currentMute.id,
      );
      setMembers((items) =>
        items.map((item) =>
          item.membershipId === target.membershipId
            ? { ...item, currentMute: null }
            : item,
        ),
      );
    } catch (failure) {
      setError(serverErrorMessage(failure));
      await load(null, true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="moderation-panel">
      <h2>Moderación</h2>
      {loading && <p role="status">Cargando miembros…</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          {pending ? (
            <button onClick={() => void apply(true)}>Reintentar mute</button>
          ) : (
            <button onClick={() => void load()}>Reintentar miembros</button>
          )}
        </div>
      )}
      {!loading && !error && (
        <button onClick={() => void load()}>Actualizar miembros</button>
      )}
      {nextCursor && (
        <button disabled={loading} onClick={() => void load(nextCursor)}>
          Cargar más miembros
        </button>
      )}
      {members.length > 0 && (
        <>
          <label>
            Miembro
            <select
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              {members.map((item) => (
                <option key={item.membershipId} value={item.membershipId}>
                  {item.displayName}
                </option>
              ))}
            </select>
          </label>
          <label>
            Duración del mute en minutos
            <input
              aria-label="Duración del mute en minutos"
              value={duration}
              inputMode="numeric"
              onChange={(event) => setDuration(event.target.value)}
            />
          </label>
          <button disabled={busy} onClick={() => void apply()}>
            Aplicar mute
          </button>
        </>
      )}
      {members.map(
        (item) =>
          item.currentMute && (
            <p key={item.membershipId}>
              Mute vigente hasta{' '}
              {new Date(item.currentMute.expiresAt).toLocaleString('es-AR')}{' '}
              <button
                disabled={busy}
                aria-label={`Levantar mute de ${item.displayName}`}
                onClick={() => void revoke(item)}
              >
                Levantar mute
              </button>
            </p>
          ),
      )}
    </section>
  );
}
