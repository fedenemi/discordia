import './server-initials.css';

/** Keep every word's initial so long names crop symmetrically inside the icon.
 * Font scaling stops at five words; truncating the string would discard its
 * center and produce a different fallback as the icon's available size changes. */
export function ServerInitials({ name }: { name: string }) {
  const words = name.match(/\S+/gu) ?? [];
  const initials = words.map((word) => Array.from(word)[0]).join('') || 'DS';
  const scale = [1, 1, 1, 0.94, 0.88, 0.82][Math.min(words.length, 5)];
  return (
    <span className="server-initials" aria-hidden="true">
      <span className="server-initials-text" style={{ fontSize: `${scale}em` }}>
        {initials}
      </span>
    </span>
  );
}
