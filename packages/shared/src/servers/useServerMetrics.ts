import {
  useEffect,
  useMemo,
  useSyncExternalStore,
  useCallback,
  useRef,
  useState,
} from 'react';
import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import {
  metricPreset,
  validMetricPeriod,
  ServerMetricError,
  type MetricPeriod,
  type MetricOwner,
  type MetricValues,
  type ServerMetricsAdapter,
} from './serverMetrics';

function identity() {
  const s = getActiveSession();
  return s ? `${s.identity.userId}/${s.identity.sessionId}` : '';
}
type View = {
  period: MetricPeriod;
  values: MetricValues;
  loading: Partial<Record<MetricOwner, boolean>>;
  errors: Partial<Record<MetricOwner, string>>;
  denied: boolean;
  validation: string;
};
const initial = (): View => ({
  period: metricPreset(7),
  values: {},
  loading: {},
  errors: {},
  denied: false,
  validation: '',
});

/** Both platforms bind the same date draft and preset transitions. */
export function useMetricPeriodForm(apply: (period: MetricPeriod) => void) {
  const [draft, setDraft] = useState(() => metricPreset(7));
  return {
    draft,
    setStartDate: (startDate: string) =>
      setDraft((current) => ({ ...current, startDate })),
    setEndDate: (endDate: string) =>
      setDraft((current) => ({ ...current, endDate })),
    apply: () => apply(draft),
    preset(days: number) {
      const period = metricPreset(days);
      setDraft(period);
      apply(period);
    },
  };
}

/** One owner per mounted server/session; abort and generation checks retire late results. */
class MetricsOwner {
  view = initial();
  private listeners = new Set<() => void>();
  private controllers: Partial<Record<MetricOwner, AbortController>> = {};
  private active = false;
  constructor(
    private id: string,
    private adapter?: ServerMetricsAdapter,
  ) {}
  getSnapshot = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private update(patch: Partial<View>) {
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  setActive(active: boolean) {
    this.dispose();
    this.active = active;
    if (active) {
      this.update({ denied: false });
      void this.load('servers');
      void this.load('messages');
    }
    if (!active) this.update({ values: {}, errors: {}, loading: {} });
  }
  dispose = () => {
    this.active = false;
    Object.values(this.controllers).forEach((c) => c?.abort());
  };
  apply = (period: MetricPeriod) => {
    if (!validMetricPeriod(period)) {
      this.update({
        validation: 'Elegí hasta 90 fechas UTC, sin incluir días futuros.',
      });
      return;
    }
    this.dispose();
    this.active = true;
    this.update({
      period,
      values: {},
      errors: {},
      loading: {},
      validation: '',
    });
    void this.load('servers');
    void this.load('messages');
  };
  load = async (owner: MetricOwner) => {
    if (!this.active || this.view.denied) return;
    this.controllers[owner]?.abort();
    const controller = new AbortController();
    this.controllers[owner] = controller;
    this.update({
      loading: { ...this.view.loading, [owner]: true },
      errors: { ...this.view.errors, [owner]: '' },
    });
    try {
      if (!this.adapter) throw new ServerMetricError('temporary');
      const values = await this.adapter.read(
        owner,
        this.id,
        this.view.period,
        controller.signal,
      );
      if (!controller.signal.aborted && this.active) {
        // A successful older Servers response must retire a previously observed
        // growth value; only a failed read may retain stale owner values.
        const owned =
          owner === 'servers'
            ? {
                new_members: values.new_members,
                total_members: values.total_members,
              }
            : {
                active_members: values.active_members,
                messages_sent: values.messages_sent,
              };
        this.update({ values: { ...this.view.values, ...owned } });
      }
    } catch (error) {
      if (controller.signal.aborted || !this.active) return;
      if (error instanceof ServerMetricError && error.code === 'denied') {
        this.dispose();
        this.update({ values: {}, denied: true, errors: {}, loading: {} });
      } else
        this.update({
          errors: {
            ...this.view.errors,
            [owner]:
              'No pudimos actualizar estas métricas. Los valores anteriores pueden estar desactualizados.',
          },
        });
    } finally {
      if (!controller.signal.aborted && this.active)
        this.update({ loading: { ...this.view.loading, [owner]: false } });
    }
  };
}
export function useServerMetrics(
  id: string,
  adapter: ServerMetricsAdapter | undefined,
  enabled: boolean,
) {
  const session = useSyncExternalStore(subscribeToSession, identity, identity);
  const owner = useMemo(
    () => new MetricsOwner(id, adapter),
    [id, adapter, session],
  );
  const view = useSyncExternalStore(
    owner.subscribe,
    owner.getSnapshot,
    owner.getSnapshot,
  );
  useEffect(() => {
    owner.setActive(enabled && !!session);
    return owner.dispose;
  }, [owner, enabled, session]);
  return {
    ...(enabled && session ? view : initial()),
    apply: owner.apply,
    retry: owner.load,
  };
}

type ActivityScope = {
  day?: string;
  controller?: AbortController;
  entered?: boolean;
};

/** Physical foreground transitions admit one read; transport recovery is never activity. */
export function useServerActivity(
  id: string,
  adapter: ServerMetricsAdapter | undefined,
  visible: boolean,
  readable = true,
) {
  const session = useSyncExternalStore(subscribeToSession, identity, identity);
  const state = useRef<ActivityScope>({});
  useEffect(() => {
    state.current.controller?.abort();
    state.current = {};
    return () => state.current.controller?.abort();
  }, [id, adapter, session, visible]);
  const observe = useCallback(() => {
    if (!visible || !readable || !adapter || !session) return;
    const day = new Date().toISOString().slice(0, 10);
    if (state.current.day === day || state.current.controller) return;
    const captured = state.current;
    captured.entered = true;
    const controller = new AbortController();
    captured.controller = controller;
    void adapter
      .observe(id, controller.signal)
      .then(() => {
        if (!controller.signal.aborted) captured.day = day;
      })
      .catch(() => {
        /* Reading remains usable; the next real interaction retries. */
      })
      .finally(() => {
        if (captured.controller === controller) captured.controller = undefined;
      });
  }, [id, adapter, visible, readable, session]);
  useEffect(() => {
    if (!state.current.entered) observe();
  }, [observe, session]);
  return observe;
}
