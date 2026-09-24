import { useEffect, useState } from 'react';
import {
  RecoveryScreen,
  ResetPasswordScreen,
} from './features/auth/PasswordRecoveryScreen';
import {
  useAuthSession,
  type PasswordRecoveryAdapter,
  type RecoveryCredentials,
  type LoginHandler,
  type LogoutHandler,
  type RefreshSessionHandler,
  type RegisterHandler,
  type ProfileReader,
  type ProfileUpdater,
  type ServersAdapter,
  type ChannelMessagesAdapter,
  type InvitationsAdapter,
  type UnreadAdapter,
} from '@discordia/shared';
import { AuthScreen } from './features/auth/AuthScreen';
import { RegisterScreen } from './features/auth/RegisterScreen';
import {
  consumeRecoveryCredentials,
  routeFromPathname,
  type AuthRoute,
} from './features/auth/routing';
import { ProfileScreen } from './features/profile/ProfileScreen';
import { ServersScreen } from './features/servers/ServersScreen';
import { AppSidebar } from './components/ui/AppSidebar';
import './styles.css';

type AppProps = Readonly<{
  login: LoginHandler;
  register: RegisterHandler;
  logout: LogoutHandler;
  refreshSession: RefreshSessionHandler;
  recoveryAdapter: PasswordRecoveryAdapter;
  profileReader?: ProfileReader;
  profileUpdater?: ProfileUpdater;
  serversAdapter?: ServersAdapter;
  messagesAdapter?: ChannelMessagesAdapter;
  invitationsAdapter?: InvitationsAdapter;
  unreadAdapter?: UnreadAdapter;
}>;

function useNavigation() {
  const [route, setRoute] = useState(() =>
    routeFromPathname(window.location.pathname),
  );
  useEffect(() => {
    const update = () => setRoute(routeFromPathname(window.location.pathname));
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, []);
  function navigate(next: AuthRoute, replace = false) {
    window.history[replace ? 'replaceState' : 'pushState'](null, '', next);
    setRoute(next);
  }
  return { route, navigate };
}

function useSessionLifecycle(
  logout: LogoutHandler,
  refreshSession: RefreshSessionHandler,
  navigate: (route: AuthRoute, replace?: boolean) => void,
) {
  const { user, session, logOut: clearSession } = useAuthSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!session) return;
    const expiry = Date.parse(session.accessTokenExpiresAt);
    const delay = Number.isNaN(expiry)
      ? 0
      : Math.max(0, expiry - Date.now() - 60_000);
    const timeout = window.setTimeout(() => {
      void refreshSession().catch(() => {
        clearSession();
        navigate('/login', true);
      });
    }, delay);
    return () => window.clearTimeout(timeout);
  }, [session, clearSession, refreshSession, navigate]);
  async function logOut() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await logout();
      clearSession();
      navigate('/login', true);
    } catch {
      setError('No pudimos cerrar la sesión. Intentá nuevamente.');
    } finally {
      setBusy(false);
    }
  }
  return {
    user,
    sessionKey: session
      ? `${session.identity.userId}:${session.identity.sessionId}`
      : user?.email,
    busy,
    error,
    logOut,
  };
}

export function App({
  login,
  register,
  logout,
  refreshSession,
  recoveryAdapter,
  profileReader,
  profileUpdater,
  serversAdapter,
  messagesAdapter,
  invitationsAdapter,
  unreadAdapter,
}: AppProps) {
  const { route, navigate } = useNavigation();
  const [recoveryCredentials] = useState<RecoveryCredentials | undefined>(() =>
    consumeRecoveryCredentials(),
  );
  const auth = useSessionLifecycle(logout, refreshSession, navigate);
  if (route === '/profile' && auth.user) {
    return (
      <div className="servers-shell">
        <AppSidebar
          user={auth.user}
          home={() => navigate('/home')}
          profile={() => navigate('/profile')}
          logout={() => void auth.logOut()}
          logoutBusy={auth.busy}
          logoutError={auth.error}
          active="profile"
        />
        <ProfileScreen
          onBack={() => navigate('/home')}
          onLogout={() => void auth.logOut()}
          logoutBusy={auth.busy}
          logoutError={auth.error}
          reader={profileReader}
          updater={profileUpdater}
        />
      </div>
    );
  }
  if (route === '/home' && auth.user) {
    return (
      <ServersScreen
        key={auth.sessionKey}
        user={auth.user}
        profile={() => navigate('/profile')}
        logout={() => void auth.logOut()}
        logoutBusy={auth.busy}
        logoutError={auth.error}
        adapter={serversAdapter}
        messagesAdapter={messagesAdapter}
        invitationsAdapter={invitationsAdapter}
        unreadAdapter={unreadAdapter}
      />
    );
  }
  const authRoute = route === '/home' ? '/login' : route;
  let screen = <AuthScreen login={login} navigate={navigate} />;
  if (authRoute === '/register') {
    screen = <RegisterScreen navigate={navigate} register={register} />;
  }
  if (authRoute === '/recover') {
    screen = <RecoveryScreen adapter={recoveryAdapter} navigate={navigate} />;
  }
  if (authRoute === '/reset-password') {
    screen = (
      <ResetPasswordScreen
        adapter={recoveryAdapter}
        credentials={recoveryCredentials}
        navigate={navigate}
      />
    );
  }
  return (
    <main
      className={`auth-shell${authRoute !== '/login' ? ' auth-shell--single' : ''}`}
    >
      <aside aria-label="Presentación de Discordia" className="auth-pitch">
        <p className="auth-pitch__eyebrow">Tu comunidad, en un solo lugar</p>
        <h2>Volvé a la conversación.</h2>
        <p>Campañas, partidas y amigos te esperan en Discordia.</p>
      </aside>
      {screen}
    </main>
  );
}
