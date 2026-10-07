import { useEffect, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import {
  ServerError,
  serverErrorMessage,
  type ModeratableMember,
  type ServersAdapter,
} from '@discordia/shared';
import { ServerButton } from './ServerControls';
import { styles } from './styles';

/** Native moderation controls keep request identity stable across an uncertain retry. */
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
  const [pending, setPending] = useState<{
    member: ModeratableMember;
    requestId: string;
    expiresAt: string;
  } | null>(null);

  async function load(cursor: string | null = null, preserveError = false) {
    setLoading(true);
    if (!preserveError) setError('');
    try {
      if (!adapter.listModeratableMembers) throw new Error('Moderation unavailable');
      const page = await adapter.listModeratableMembers(serverId, cursor);
      setMembers(current =>
        cursor
          ? [
              ...current,
              ...page.members.filter(
                member =>
                  !current.some(
                    existing => existing.membershipId === member.membershipId,
                  ),
              ),
            ]
          : page.members,
      );
      setNextCursor(page.nextCursor);
      if (!cursor) {
        setSelected(current =>
          page.members.some(member => member.membershipId === current)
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
        if (!adapter.listModeratableMembers) throw new Error('Moderation unavailable');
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

  const selectedMember = members.find(item => item.membershipId === selected);
  async function apply(retry = false) {
    const minutes = Number(duration);
    if (!retry && (!selectedMember || !Number.isFinite(minutes) || minutes <= 0)) {
      setError('Ingresá una duración mayor que cero.');
      return;
    }
    const next = retry
      ? pending
      : {
          member: selectedMember!,
          requestId: randomUUID(),
          expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
        };
    if (!next) return;
    setPending(next);
    setBusy(true);
    setError('');
    try {
      if (!adapter.applyMemberMute) throw new Error('Moderation unavailable');
      const mute = await adapter.applyMemberMute(serverId, next.member.membershipId, {
        requestId: next.requestId,
        expiresAt: next.expiresAt,
      });
      setMembers(items =>
        items.map(item =>
          item.membershipId === next.member.membershipId
            ? { ...item, currentMute: mute }
            : item,
        ),
      );
      setPending(null);
    } catch (failure) {
      const uncertain = !(failure instanceof ServerError) || failure.outcomeUncertain;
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
  async function revoke(member: ModeratableMember) {
    if (!member.currentMute) return;
    setBusy(true);
    try {
      if (!adapter.revokeMemberMute) throw new Error('Moderation unavailable');
      await adapter.revokeMemberMute(
        serverId,
        member.membershipId,
        member.currentMute.id,
      );
      setMembers(items =>
        items.map(item =>
          item.membershipId === member.membershipId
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
    <View style={styles.cardBody}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        Moderación
      </Text>
      {loading && (
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          Cargando miembros…
        </Text>
      )}
      {Boolean(error) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
      {Boolean(error) && (
        <ServerButton
          title={pending ? 'Reintentar mute' : 'Reintentar miembros'}
          onPress={() => void (pending ? apply(true) : load())}
        />
      )}
      {!loading && !error && (
        <ServerButton title="Actualizar miembros" onPress={() => void load()} />
      )}
      {nextCursor && (
        <ServerButton
          title="Cargar más miembros"
          disabled={loading}
          onPress={() => void load(nextCursor)}
        />
      )}
      {members.map(member => (
        <View key={member.membershipId}>
          <Text style={styles.text}>{member.displayName}</Text>
          <ServerButton
            title={
              selected === member.membershipId
                ? `${member.displayName} seleccionado`
                : `Seleccionar a ${member.displayName}`
            }
            accessibilityLabel={`Seleccionar a ${member.displayName}`}
            disabled={busy || selected === member.membershipId}
            onPress={() => setSelected(member.membershipId)}
          />
          {member.currentMute ? (
            <>
              <Text style={styles.hint}>
                Mute vigente hasta{' '}
                {new Date(member.currentMute.expiresAt).toLocaleString('es-AR')}
              </Text>
              <ServerButton
                title="Levantar mute"
                accessibilityLabel={`Levantar mute de ${member.displayName}`}
                disabled={busy}
                onPress={() => void revoke(member)}
              />
            </>
          ) : null}
        </View>
      ))}
      {members.length > 0 && (
        <>
          {selectedMember ? (
            <Text style={styles.hint}>
              Miembro seleccionado: {selectedMember.displayName}
            </Text>
          ) : null}
          <TextInput
            accessibilityLabel="Duración del mute en minutos"
            value={duration}
            keyboardType="numeric"
            onChangeText={setDuration}
            style={styles.input}
          />
          <ServerButton
            primary
            title="Aplicar mute"
            disabled={busy}
            onPress={() => void apply()}
          />
        </>
      )}
    </View>
  );
}
