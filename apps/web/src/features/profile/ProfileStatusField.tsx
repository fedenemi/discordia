import { profileStatusLength, type useProfileEditor } from '@discordia/shared';

/** Empty input explicitly clears the saved status; omission never does. */
export function ProfileStatusField({
  editor,
}: {
  editor: ReturnType<typeof useProfileEditor>;
}) {
  return (
    <div className="profile-field profile-field--status">
      <label htmlFor="profile-status">Estado personalizado</label>
      <input
        id="profile-status"
        value={editor.values.customStatus ?? ''}
        disabled={editor.busy}
        aria-invalid={Boolean(editor.errors.customStatus)}
        aria-describedby="profile-status-help profile-status-error"
        onChange={(event) =>
          editor.setField('customStatus', event.currentTarget.value)
        }
      />
      <p id="profile-status-help" className="profile-field-help">
        {profileStatusLength(editor.values.customStatus ?? '')}/64 · Dejalo
        vacío para quitarlo.
      </p>
      <p
        id="profile-status-error"
        className="profile-field-error"
        role={editor.errors.customStatus ? 'alert' : undefined}
      >
        {editor.errors.customStatus}
      </p>
    </div>
  );
}
