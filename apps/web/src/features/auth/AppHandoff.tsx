type AppHandoffProps = {
  /** A `discordia://` link built by Shared from the proof this page holds. */
  href: string;
  children: string;
};

/**
 * Offer to continue in the Android app. Invitation and recovery links are
 * HTTPS pages, so on a phone they open this site even when the app is
 * installed. The link is only shown to Android browsers, where the app can
 * exist, and it is a choice: the page never opens the app by itself, and it
 * stays usable when the app is not installed.
 */
export function AppHandoff({ href, children }: AppHandoffProps) {
  if (!/Android/i.test(navigator.userAgent)) return null;
  return (
    <a className="auth__link" href={href}>
      {children}
    </a>
  );
}
