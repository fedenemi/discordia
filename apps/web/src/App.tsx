import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, Outlet, Route, Routes, useNavigate } from 'react-router-dom';
import {
  RecoveryScreen,
  ResetPasswordScreen,
} from './features/auth/PasswordRecoveryScreen';
import {
  useAuthSession,
  type PasswordRecoveryAdapter,
  type LoginHandler,
  type LogoutHandler,
  type RefreshSessionHandler,
  type RegisterHandler,
  type ProfileReader,
  type ProfileUpdater,
  type ServersAdapter,
  type ChannelMessagesWithHistoryAdapter,
  type InvitationsAdapter,
  type UnreadAdapter,
  type InvitationRedemption,
} from '@discordia/shared';
import { AuthScreen } from './features/auth/AuthScreen';
import { RegisterScreen } from './features/auth/RegisterScreen';
import {
  consumeRecoveryCredentials,
  type AuthRoute,
} from './features/auth/routing';
import { ProfileScreen } from './features/profile/ProfileScreen';
import { AppLayout } from './features/AppLayout';
import { ChatsScreen } from './features/chats/ChatsScreen';
import { NotificationsScreen } from './features/notifications-inbox/NotificationsScreen';
import {
  AndroidInvitationLink,
  JoinInvitationScreen,
} from './features/servers/JoinInvitationScreen';
import { ROUTES, serverPath } from './core/navigation/routes';
import { RequireAuth, RequireGuest } from './core/navigation/guards';
import { useInvitationFlow } from './features/invitations/useInvitationFlow';
import './styles.css';
import { MyServersScreen } from './features/servers/my-servers/MyServersScreen';
import { CreateServerScreen } from './features/servers/my-servers/CreateServerScreen';
import { ServerDetailsScreen } from './features/servers/server-details/ServerDetailsScreen';

type AppProps = Readonly<{
  login: LoginHandler;
  register: RegisterHandler;
  logout: LogoutHandler;
  refreshSession: RefreshSessionHandler;
  recoveryAdapter: PasswordRecoveryAdapter;
  profileReader?: ProfileReader;
  profileUpdater?: ProfileUpdater;
  serversAdapter?: ServersAdapter;
  messagesAdapter?: ChannelMessagesWithHistoryAdapter;
  invitationsAdapter?: InvitationsAdapter;
  unreadAdapter?: UnreadAdapter;
  redeemInvitation?: InvitationRedemption;
  initialInviteToken?: string;
}>;

function useSessionLifecycle(
  logout: LogoutHandler,
  refreshSession: RefreshSessionHandler,
  goTo: (route: AuthRoute, replace?: boolean) => void,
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
        goTo(ROUTES.LOGIN, true);
      });
    }, delay);
    return () => window.clearTimeout(timeout);
  }, [session, clearSession, refreshSession, goTo]);
  async function logOut() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await logout();
      clearSession();
      goTo(ROUTES.LOGIN, true);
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

function AuthLayout({
  children,
  invitePrompt,
  onCancelInvite,
}: Readonly<{
  children: ReactNode;
  invitePrompt?: string;
  onCancelInvite?: () => void;
}>) {
  return (
    <main className="auth-shell">
      <aside aria-label="Presentación de Discordia" className="auth-pitch">
        <p className="auth-pitch__eyebrow">Tu comunidad, en un solo lugar</p>
        <h2>Volvé a la conversación.</h2>
        <p>Campañas, partidas y amigos te esperan en Discordia.</p>
        {invitePrompt && onCancelInvite && (
          <>
            <p>Iniciá sesión para confirmar tu ingreso al servidor.</p>
            <AndroidInvitationLink token={invitePrompt} />
            <button
              className="text-link"
              onClick={onCancelInvite}
              type="button"
            >
              Cancelar invitación
            </button>
          </>
        )}
      </aside>
      {children}
    </main>
  );
}

/** Layout route para /login, /register, /recover, /reset-password. */
function GuestLayoutRoute() {
  return (
    <AuthLayout>
      <Outlet />
    </AuthLayout>
  );
}

function InviteRoute({
  isAuthenticated,
  invite,
  redeemInvitation,
  login,
  onJoined,
  authNavigate,
}: Readonly<{
  isAuthenticated: boolean;
  invite: ReturnType<typeof useInvitationFlow>;
  redeemInvitation?: InvitationRedemption;
  login: LoginHandler;
  onJoined: (serverId: string) => void;
  authNavigate: (route: AuthRoute, replace?: boolean) => void;
}>) {
  const navigate = useNavigate();

  if (!invite.pendingInvite) {
    return (
      <main className="auth-shell invite-shell">
        <section className="auth-card invite-card">
          <h1>Invitación no válida</h1>
          <p>El enlace está incompleto o ya no está disponible.</p>
          <div className="invite-actions">
            <button
              onClick={() =>
                navigate(isAuthenticated ? ROUTES.HOME : ROUTES.LOGIN, {
                  replace: true,
                })
              }
            >
              Continuar
            </button>
          </div>
        </section>
      </main>
    );
  }

  if (isAuthenticated && redeemInvitation) {
    return (
      <JoinInvitationScreen
        token={invite.pendingInvite}
        redeem={redeemInvitation}
        onJoined={onJoined}
        onCancel={invite.leaveInvite}
        onLogin={() => {
          invite.clearInvite();
          navigate(ROUTES.LOGIN);
        }}
      />
    );
  }

  if (isAuthenticated && !redeemInvitation) {
    return (
      <main className="auth-shell invite-shell">
        <section className="auth-card invite-card">
          <h1>Invitación no disponible</h1>
          <p>No pudimos abrir esta invitación ahora.</p>
          <div className="invite-actions">
            <button onClick={invite.leaveInvite}>Mis servidores</button>
          </div>
        </section>
      </main>
    );
  }

  return (
    <AuthLayout
      invitePrompt={invite.pendingInvite}
      onCancelInvite={invite.leaveInvite}
    >
      <AuthScreen login={login} navigate={authNavigate} />
    </AuthLayout>
  );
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
  redeemInvitation,
  initialInviteToken,
}: AppProps) {
  const routerNavigate = useNavigate();
  function goTo(route: AuthRoute, replace = false) {
    routerNavigate(route, { replace });
  }

  const [recoveryCredentials] = useState(() => consumeRecoveryCredentials());

  const auth = useSessionLifecycle(logout, refreshSession, goTo);
  const isAuthenticated = Boolean(auth.user);
  const invite = useInvitationFlow(
    auth.sessionKey,
    isAuthenticated,
    initialInviteToken,
  );

  function authNavigate(route: AuthRoute, replace = false) {
    goTo(
      route === ROUTES.HOME && invite.pendingInvite ? ROUTES.INVITE : route,
      replace,
    );
  }

  return (
    <Routes>
      <Route
        path={ROUTES.INVITE}
        element={
          <InviteRoute
            isAuthenticated={isAuthenticated}
            invite={invite}
            redeemInvitation={redeemInvitation}
            login={login}
            onJoined={(serverId) => {
              invite.clearInvite();
              routerNavigate(serverPath(serverId), { replace: true });
            }}
            authNavigate={authNavigate}
          />
        }
      />

      <Route
        element={
          <RequireGuest
            isAuthenticated={isAuthenticated}
            redirectTo={invite.postLoginDestination}
          />
        }
      >
        <Route element={<GuestLayoutRoute />}>
          <Route
            path={ROUTES.LOGIN}
            element={<AuthScreen login={login} navigate={authNavigate} />}
          />
          <Route
            path={ROUTES.REGISTER}
            element={
              <RegisterScreen navigate={authNavigate} register={register} />
            }
          />
          <Route
            path={ROUTES.RECOVER}
            element={
              <RecoveryScreen adapter={recoveryAdapter} navigate={goTo} />
            }
          />
          <Route
            path={ROUTES.RESET_PASSWORD}
            element={
              <ResetPasswordScreen
                adapter={recoveryAdapter}
                credentials={recoveryCredentials}
                navigate={goTo}
              />
            }
          />
          <Route
            path="/password-recovery"
            element={
              <ResetPasswordScreen
                adapter={recoveryAdapter}
                credentials={recoveryCredentials}
                navigate={goTo}
              />
            }
          />
        </Route>
      </Route>

      <Route element={<RequireAuth isAuthenticated={isAuthenticated} />}>
        <Route
          path={`${ROUTES.HOME}/server/:serverId`}
          element={
            <ServerDetailsScreen
              adapter={serversAdapter}
              messagesAdapter={messagesAdapter}
              refreshSession={refreshSession}
              invitationsAdapter={invitationsAdapter}
              unreadAdapter={unreadAdapter}
            />
          }
        />

        <Route
          element={
            auth.user && (
              <AppLayout
                key={auth.sessionKey}
                user={auth.user}
                logout={() => void auth.logOut()}
                logoutBusy={auth.busy}
                logoutError={auth.error}
              />
            )
          }
        >
          <Route path={ROUTES.HOME} element={<Outlet />}>
            <Route
              index
              element={
                <MyServersScreen
                  adapter={serversAdapter}
                  unreadAdapter={unreadAdapter}
                />
              }
            />
            <Route
              path="create"
              element={<CreateServerScreen adapter={serversAdapter} />}
            />
          </Route>
          <Route path={ROUTES.CHATS} element={<ChatsScreen />} />
          <Route
            path={ROUTES.NOTIFICATIONS}
            element={<NotificationsScreen />}
          />
          <Route
            path={ROUTES.PROFILE}
            element={
              <ProfileScreen
                onBack={() => goTo(ROUTES.HOME)}
                onLogout={() => void auth.logOut()}
                logoutBusy={auth.busy}
                logoutError={auth.error}
                reader={profileReader}
                updater={profileUpdater}
              />
            }
          />
        </Route>
      </Route>

      <Route
        path="*"
        element={
          <Navigate to={isAuthenticated ? ROUTES.HOME : ROUTES.LOGIN} replace />
        }
      />
    </Routes>
  );
}
