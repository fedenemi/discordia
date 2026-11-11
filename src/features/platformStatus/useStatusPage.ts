import { useEffect, useRef, useState } from 'react';
import { readStatus, statusError } from './api';
import type { PlatformIncident, PlatformSnapshot } from './contract';

/** A failed refresh does not discard the publication form or its retained retry ID. */
export function useStatusPage() {
  const [result, setResult] = useState<{
    key: string;
    snapshot?: PlatformSnapshot;
    error?: string;
  }>();
  const [catalog, setCatalog] = useState<PlatformSnapshot['services']>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const key = `${cursor}:${revision}`;
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const value = await readStatus(cursor, controller.signal);
        if (!controller.signal.aborted) {
          setResult({ key, snapshot: value });
          setCatalog(value.services);
        }
      } catch {
        if (!controller.signal.aborted)
          setResult({ key, error: 'Status unavailable. Try refreshing.' });
      }
    }
    void read();
    return () => controller.abort();
  }, [cursor, key]);
  const refresh = () => {
    setCursor(null);
    setRevision(value => value + 1);
  };
  const current = result?.key === key ? result : undefined;
  return {
    snapshot: current?.snapshot,
    catalog,
    cursor,
    setCursor,
    readError: current?.error,
    refresh,
  };
}

/** Serialize user-confirmed commands and report writes separately from later reads.
 * Cancellation stops client work but cannot promise that a server commit was undone. */
export function useIncidentCommands(refresh: () => void) {
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const pending = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  async function mutate(operation: (signal: AbortSignal) => Promise<PlatformIncident>) {
    if (pending.current || !lifetime.current) return false;
    pending.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    const signal = lifetime.current.signal;
    try {
      const result = await operation(signal);
      if (signal.aborted) return false;
      setFeedback(
        result.resolved_at
          ? 'Incident resolved. Clients update on their next status read.'
          : 'Incident published. Clients update on their next status read.',
      );
      refresh();
      return true;
    } catch (failure) {
      if (!signal.aborted) setError(statusError(failure));
      return false;
    } finally {
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  return { feedback, error, busy, mutate };
}
