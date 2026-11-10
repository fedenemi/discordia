import {
  ACTIVITY_PREFERENCE_OPTIONS,
  getActivityPreferenceLabel,
  useActionToasts,
  useActivityPreference,
  type ActivityPreference,
  type ProfileReader,
  type ProfileUpdater,
} from '@discordia/shared';
import { useEffect, useRef, useState } from 'react';
import './activity-preference.css';

export type ActivityPreferenceSelectorProps = Readonly<{
  reader: ProfileReader;
  updater: ProfileUpdater;
}>;

export function ActivityPreferenceSelector({
  reader,
  updater,
}: ActivityPreferenceSelectorProps) {
  const { preference, loading, saving, uncertain, error, refresh, save } =
    useActivityPreference(reader, updater);
  const [selected, setSelected] = useState<ActivityPreference>('automatic');
  const toasts = useActionToasts();
  const prevPreferenceRef = useRef(preference);

  useEffect(() => {
    if (preference) {
      setSelected(preference);
      if (
        prevPreferenceRef.current &&
        prevPreferenceRef.current !== preference
      ) {
        toasts?.publish('Estado de actividad guardado correctamente.');
      }
    }
    prevPreferenceRef.current = preference;
  }, [preference, toasts]);

  const handleSave = async () => {
    if (selected === preference || saving || loading || uncertain) return;
    await save(selected);
  };

  const isSaveDisabled =
    loading || saving || uncertain || !preference || selected === preference;

  return (
    <section
      className="activity-preference-section"
      aria-label="Estado de actividad"
    >
      <div className="activity-preference-header">
        <h3 id="activity-preference-title">Estado de actividad</h3>
        <span
          className="activity-preference-confirmed"
          aria-live="polite"
          data-testid="confirmed-preference"
        >
          {loading
            ? 'Cargando estado…'
            : `Confirmado: ${getActivityPreferenceLabel(preference)}`}
        </span>
      </div>

      <div className="activity-preference-controls">
        <label htmlFor="activity-preference-select" className="visually-hidden">
          Elegir estado de actividad
        </label>
        <select
          id="activity-preference-select"
          className="activity-preference-select"
          aria-label="Elegir estado de actividad"
          value={selected}
          disabled={loading || saving || uncertain}
          onChange={(event) =>
            setSelected(event.currentTarget.value as ActivityPreference)
          }
        >
          {ACTIVITY_PREFERENCE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          className="primary-button activity-preference-save"
          disabled={isSaveDisabled}
          onClick={() => void handleSave()}
        >
          {saving ? 'Guardando…' : 'Guardar estado'}
        </button>
      </div>

      {uncertain && (
        <div
          className="activity-preference-uncertain"
          role="alert"
          aria-live="assertive"
        >
          <p>
            No pudimos confirmar el guardado. Consultá el perfil antes de
            intentar nuevamente.
          </p>
          <button
            type="button"
            className="secondary-button"
            disabled={loading || saving}
            onClick={() => void refresh()}
          >
            Consultar perfil
          </button>
        </div>
      )}

      {error && !uncertain && (
        <div role="alert">
          <p className="activity-preference-error">{error}</p>
          {!preference && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void refresh()}
            >
              Reintentar consulta
            </button>
          )}
        </div>
      )}
    </section>
  );
}
