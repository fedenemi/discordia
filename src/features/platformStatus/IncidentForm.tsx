import { useState, type FormEvent } from 'react';
import type { Publication } from './api';
import type { PlatformService } from './contract';

type Props = {
  services: { id: PlatformService; name: string }[];
  busy: boolean;
  submit: (command: Publication) => Promise<boolean>;
};

/** Freeze content and retry ID during review, including after an uncertain response. */
function usePublication(submit: Props['submit']) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState<'degraded' | 'maintenance'>('degraded');
  const [selected, setSelected] = useState<PlatformService[]>([]);
  const [review, setReview] = useState<Publication | null>(null);
  const [attempted, setAttempted] = useState(false);
  function prepare(event: FormEvent) {
    event.preventDefault();
    if (selected.length && title.trim() && description.trim()) {
      setReview({
        id: crypto.randomUUID(),
        title: title.trim(),
        description: description.trim(),
        kind,
        services: selected,
      });
      setAttempted(false);
    }
  }
  async function confirm() {
    if (!review) return;
    setAttempted(true);
    if (await submit(review)) {
      setReview(null);
      setTitle('');
      setDescription('');
      setSelected([]);
    }
  }
  return {
    title,
    setTitle,
    description,
    setDescription,
    kind,
    setKind,
    selected,
    setSelected,
    review,
    attempted,
    prepare,
    confirm,
    cancel: () => setReview(null),
  };
}

type Draft = ReturnType<typeof usePublication>;
export function IncidentForm({ services, busy, submit }: Props) {
  const draft = usePublication(submit);
  return (
    <section className="publish-card" aria-labelledby="publish-incident-heading">
      <h2 id="publish-incident-heading" className="status-section-title">
        Publish an incident
      </h2>
      <p className="publish-hint">
        Shown to every signed-in user until an incident is resolved.
      </p>
      <form className="publish-form" onSubmit={draft.prepare}>
        <fieldset disabled={busy || !!draft.review}>
          <TextFields draft={draft} />
          <ServiceChoices draft={draft} services={services} />
          <button className="publish-submit" disabled={!draft.selected.length}>
            Review publication
          </button>
        </fieldset>
      </form>
      {draft.review && <PublicationReview draft={draft} busy={busy} />}
    </section>
  );
}

function TextFields({ draft }: { draft: Draft }) {
  return (
    <>
      <label>
        Title
        <input
          required
          maxLength={120}
          value={draft.title}
          onChange={event => draft.setTitle(event.target.value)}
        />
      </label>
      <label>
        Description
        <textarea
          required
          maxLength={2000}
          rows={4}
          value={draft.description}
          onChange={event => draft.setDescription(event.target.value)}
        />
      </label>
      <label>
        Type
        <select
          value={draft.kind}
          onChange={event => draft.setKind(event.target.value as Draft['kind'])}
        >
          <option value="degraded">Degraded</option>
          <option value="maintenance">Maintenance</option>
        </select>
      </label>
    </>
  );
}

function ServiceChoices({
  draft,
  services,
}: {
  draft: Draft;
  services: Props['services'];
}) {
  return (
    <fieldset className="service-choices">
      <legend>Affected services</legend>
      <div className="service-choice-list">
        {services.map(service => (
          <label className="service-choice" key={service.id}>
            <input
              type="checkbox"
              checked={draft.selected.includes(service.id)}
              onChange={event =>
                draft.setSelected(current =>
                  event.target.checked
                    ? [...current, service.id]
                    : current.filter(id => id !== service.id),
                )
              }
            />
            <span>{service.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function PublicationReview({ draft, busy }: { draft: Draft; busy: boolean }) {
  return (
    <div className="confirm-panel" role="group" aria-label="Confirm publication">
      <p className="confirm-title">
        Publish “{draft.review?.title}” as {draft.review?.kind} to all signed-in users?
      </p>
      {draft.attempted && (
        <p className="confirm-detail">
          A previous attempt may have saved this notice. Retrying uses the same ID.
        </p>
      )}
      <div className="confirm-actions">
        <button disabled={busy} onClick={() => void draft.confirm()}>
          {busy
            ? 'Saving…'
            : draft.attempted
              ? 'Retry same publication'
              : 'Confirm publication'}
        </button>
        <button className="secondary-button" disabled={busy} onClick={draft.cancel}>
          {draft.attempted ? 'Leave review (does not undo publication)' : 'Cancel'}
        </button>
      </div>
    </div>
  );
}
