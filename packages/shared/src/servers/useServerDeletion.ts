/** Shared confirmation and recovery intent. Platforms own storage and resource
 * effects; retirement is emitted only after validated terminal acceptance.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import { ServerError, type ServersAdapter } from './servers';
import {
  ServerDeletionError,
  assertDeletionProgress,
  normalizeDeletionConfirmation,
  parseServerDeletionOperation,
  type ServerDeletionOperation,
  type ServerDeletionState,
  type ServerDeletionActions,
  type ServerDeletionRecoveryStore,
} from './serverDeletion';
import { serializeDeletionReference } from './serverDeletionRecovery';
import { retireServer, serverSessionKey } from './serverRetirement';

function initial(serverId: string): ServerDeletionState {
  return {
    serverId,
    serverName: null,
    isOwner: null,
    confirmation: '',
    phase: 'closed',
    operation: null,
    error: null,
    checking: false,
  };
}

/** Logical identity excludes access tokens so same-session renewal keeps consent.
 * Abort is paired with generation checks because adapters may ignore cancellation.
 */
export function useServerDeletion(
  serverId: string,
  servers: ServersAdapter,
  recoveryStore: ServerDeletionRecoveryStore,
  onTerminal: (operation: ServerDeletionOperation) => void,
): ServerDeletionState & ServerDeletionActions {
  const key = useSyncExternalStore(
    subscribeToSession,
    serverSessionKey,
    () => null,
  );
  const terminal = useRef(onTerminal);
  terminal.current = onTerminal;
  const [observation, observe] = useState<{
    owner?: DeletionIntent;
    state: ServerDeletionState;
  }>({ state: initial(serverId) });
  const current = useRef<DeletionIntent | null>(null);
  const owner = useMemo(
    () =>
      new DeletionIntent(
        serverId,
        servers,
        recoveryStore,
        key,
        (state) => observe({ owner: current.current!, state }),
        (operation) => terminal.current(operation),
        (intent) => current.current === intent,
      ),
    [serverId, servers, recoveryStore, key],
  );
  current.current = owner;
  useEffect(() => {
    owner.mount();
    return () => owner.dispose();
  }, [owner]);
  return {
    ...(observation.owner === owner ? observation.state : initial(serverId)),
    open: owner.open,
    editConfirmation: owner.editConfirmation,
    confirm: owner.confirm,
    cancel: owner.cancel,
    checkStatus: owner.checkStatus,
  };
}

class DeletionIntent {
  private state: ServerDeletionState;
  private active = false;
  private generation = 0;
  private busy = false;
  private sent = false;
  private notified = false;
  private controller = new AbortController();
  private readonly userId = getActiveSession()?.identity.userId;
  constructor(
    private serverId: string,
    private servers: ServersAdapter,
    private store: ServerDeletionRecoveryStore,
    private key: string | null,
    private publish: (state: ServerDeletionState) => void,
    private terminal: (operation: ServerDeletionOperation) => void,
    private current: (intent: DeletionIntent) => boolean,
  ) {
    this.state = initial(serverId);
  }
  mount() {
    this.active = true;
    this.publish(this.state);
  }
  dispose() {
    this.active = false;
    this.generation++;
    this.controller.abort();
    // Retired work only clears `busy` for its own generation, so release it
    // here: React replays effects (StrictMode), and a remounted intent that
    // stayed busy would ignore every later request.
    this.busy = false;
  }
  private valid = (generation = this.generation) =>
    this.active &&
    this.current(this) &&
    !!this.key &&
    this.key === serverSessionKey() &&
    generation === this.generation;
  private update(patch: Partial<ServerDeletionState>) {
    if (!this.valid()) return;
    this.state = { ...this.state, ...patch };
    this.publish(this.state);
  }
  private begin() {
    this.controller.abort();
    this.controller = new AbortController();
    this.sent = false;
    return ++this.generation;
  }

  open = async () => {
    if (!this.valid() || this.busy) return;
    if (this.state.operation) {
      this.update({
        phase:
          this.state.operation.status === 'completed'
            ? 'completed'
            : 'accepted_pending',
      });
      return;
    }
    const generation = this.begin();
    this.update({ ...initial(this.serverId), phase: 'loading' });
    await this.loadOwner(generation, false);
  };

  /** Ownership hints must agree on the membership incarnation. An inconsistent
   * pair is retried by an explicit read, never guessed into destructive authority.
   */
  private async loadOwner(generation: number, invalid: boolean) {
    this.busy = true;
    try {
      if (!this.servers.membership || !this.servers.deletion)
        throw new ServerDeletionError('recovery_unavailable');
      const [detail, member] = await Promise.all([
        this.servers.open(this.serverId),
        this.servers.membership.current(this.serverId, this.controller.signal),
      ]);
      if (!this.valid(generation)) return;
      if (
        detail.id !== this.serverId ||
        (member && member.serverId !== this.serverId) ||
        (member &&
          member.isOwner !== (member.membershipId === detail.ownerMembershipId))
      )
        throw new ServerDeletionError('recovery_unavailable');
      const owner = member?.isOwner === true;
      this.update({
        serverName: detail.name,
        isOwner: owner,
        confirmation: '',
        phase: owner
          ? invalid
            ? 'invalid_confirmation'
            : 'confirming'
          : 'denied',
        error: owner
          ? invalid
            ? new ServerDeletionError('invalid_confirmation')
            : null
          : new ServerDeletionError('owner_required'),
      });
    } catch (error) {
      if (!this.valid(generation)) return;
      const denied = error instanceof ServerError && error.accessDenied;
      this.update({
        isOwner: null,
        serverName: null,
        confirmation: '',
        phase: denied ? 'denied' : 'loading',
        error: new ServerDeletionError(
          denied ? 'server_unavailable' : 'recovery_unavailable',
        ),
      });
    } finally {
      if (this.valid(generation)) this.busy = false;
    }
  }

  editConfirmation = (confirmation: string) => {
    if (
      !this.valid() ||
      this.busy ||
      !this.state.isOwner ||
      !['confirming', 'invalid_confirmation'].includes(this.state.phase)
    )
      return;
    this.update({ confirmation, phase: 'confirming', error: null });
  };
  confirm = async () => {
    if (
      !this.valid() ||
      this.busy ||
      !this.servers.deletion ||
      !this.state.isOwner ||
      !['confirming', 'invalid_confirmation'].includes(this.state.phase)
    )
      return;
    const name = normalizeDeletionConfirmation(this.state.confirmation);
    if (name === null || name !== this.state.serverName) {
      this.update({
        phase: 'invalid_confirmation',
        error: new ServerDeletionError('invalid_confirmation'),
      });
      return;
    }
    const generation = this.begin();
    const confirmation = this.state.confirmation;
    this.busy = true;
    this.update({ phase: 'submitting', error: null });
    await serializeDeletionReference(this.userId!, this.serverId, () =>
      this.submit(generation, confirmation),
    );
    if (this.valid(generation)) this.busy = false;
  };

  /** Save before sending and remove only this attempt's newly prepared locator
   * on definite rejection. A retired sent request must preserve recovery even
   * when its ignored-abort response arrives later.
   */
  private async submit(generation: number, confirmation: string) {
    if (!this.valid(generation)) return;
    let prepared = false;
    try {
      const references = await this.store.read(this.userId!);
      if (!this.valid(generation)) return;
      prepared = !references.includes(this.serverId);
      await this.store.remember(this.userId!, this.serverId);
      if (!this.valid(generation)) {
        if (prepared) await this.store.forget(this.userId!, this.serverId);
        return;
      }
    } catch {
      if (this.valid(generation))
        this.update({
          phase: 'confirming',
          error: new ServerDeletionError('recovery_storage_unavailable'),
        });
      return;
    }
    this.sent = true;
    try {
      const operation = await this.servers.deletion!.confirm(
        this.serverId,
        { confirmServerName: confirmation },
        this.controller.signal,
      );
      if (this.valid(generation)) await this.accept(operation, generation);
    } catch (error) {
      if (this.valid(generation) && !this.state.operation)
        await this.rejectSubmission(error, prepared, generation);
    }
  }

  private async rejectSubmission(
    error: unknown,
    prepared: boolean,
    generation: number,
  ) {
    const failure =
      error instanceof ServerDeletionError
        ? error
        : new ServerDeletionError('outcome_uncertain');
    const definitive = [
      'owner_required',
      'server_unavailable',
      'invalid_confirmation',
      'session_expired',
    ].includes(failure.code);
    this.update({
      phase: definitive
        ? failure.code === 'invalid_confirmation'
          ? 'invalid_confirmation'
          : 'denied'
        : 'outcome_uncertain',
      error: failure,
      confirmation: definitive ? '' : this.state.confirmation,
      isOwner: definitive ? null : this.state.isOwner,
    });
    if (prepared && definitive && this.valid(generation)) {
      try {
        await this.store.forget(this.userId!, this.serverId);
      } catch {
        /* A leftover locator is safe; it grants no authority. */
      }
    }
    if (failure.code === 'invalid_confirmation' && this.valid(generation))
      await this.loadOwner(generation, true);
  }

  /** Validate even injected adapters, then fence before platform callbacks. Only
   * a live observer may forget completed references; callback retirement and
   * completion progression remain independent of storage availability.
   */
  private async accept(operation: ServerDeletionOperation, generation: number) {
    const wire = {
      server_id: operation.serverId,
      deletion_event_id: operation.deletionEventId,
      access_version: operation.accessVersion,
      requested_at: operation.requestedAt,
      status: operation.status,
      completed_at: operation.completedAt,
    };
    const validated = parseServerDeletionOperation(wire, this.serverId);
    assertDeletionProgress(this.state.operation, validated);
    this.update({
      operation: validated,
      phase:
        validated.status === 'completed' ? 'completed' : 'accepted_pending',
      checking: false,
      confirmation: '',
      error: null,
    });
    retireServer(this.serverId, this.key);
    if (!this.valid(generation)) return;
    if (!this.notified) {
      this.notified = true;
      this.terminal(validated);
    }
    if (validated.status === 'completed' && this.valid(generation)) {
      try {
        await this.store.forget(this.userId!, this.serverId);
      } catch {
        /* Completed knowledge does not depend on locator cleanup. */
      }
    }
  }

  checkStatus = async () => {
    if (!this.valid() || this.busy || !this.servers.deletion) return;
    const generation = this.begin();
    this.busy = true;
    this.update({
      checking: true,
      error: null,
      ...(!this.state.operation ? { phase: 'outcome_uncertain' as const } : {}),
    });
    try {
      const operation = await this.servers.deletion.status(
        this.serverId,
        this.controller.signal,
      );
      if (this.valid(generation))
        await serializeDeletionReference(
          this.userId!,
          this.serverId,
          async () => {
            if (this.valid(generation))
              await this.accept(operation, generation);
          },
        );
    } catch (error) {
      if (this.valid(generation))
        this.update({
          error: new ServerDeletionError(
            error instanceof ServerDeletionError &&
              error.code === 'session_expired'
              ? 'session_expired'
              : 'recovery_unavailable',
          ),
        });
    } finally {
      if (this.valid(generation)) {
        this.busy = false;
        this.update({ checking: false });
      }
    }
  };

  cancel = () => {
    if (!this.valid()) return;
    const uncertain = this.busy && this.sent && !this.state.operation;
    this.begin();
    this.busy = false;
    this.update({
      phase: uncertain ? 'outcome_uncertain' : 'closed',
      confirmation: '',
      checking: false,
      error: uncertain ? new ServerDeletionError('outcome_uncertain') : null,
    });
  };
}
