import { useState } from 'react';
import { AccountIcon } from '../../components/ui/AccountIcon';

export function MessageAvatar({ src }: { src?: string | null }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  return (
    <div className="message-avatar" aria-hidden="true">
      {src && failedUrl !== src ? (
        <img src={src} alt="" onError={() => setFailedUrl(src)} />
      ) : (
        <AccountIcon size={22} />
      )}
    </div>
  );
}
