import { useState } from 'react';
/** Image failure removes only decoration; server navigation remains usable. */
export function ServerBanner({ url }: { url?: string }) {
  const [failed, setFailed] = useState<string>();
  return url && failed !== url ? (
    <img
      className="server-banner"
      src={url}
      alt=""
      onError={() => setFailed(url)}
    />
  ) : null;
}
