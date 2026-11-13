import { useEffect, useMemo, useRef, useState } from 'react';
import {
  RecoveryScreen,
  ResetPasswordScreen,
} from './features/auth/PasswordRecoveryScreen';
import {
  useServerMetadataSession,
  useAuthSession,
  UserBlocksProvider,
  refreshProfileSummaries,
  type PasswordRecoveryAdapter,
  type RecoveryCredentials,
  type LoginHandler,
  type GoogleLoginHandler,
  type LogoutHandler,
  type RefreshSessionHandler,
  type RegisterHandler,
  type ProfileReader,
  type ProfileUpdater,
  type ServersAdapter,
  type RoleMembersAdapter,
  type RolesAdapter,
  type ChannelRoleOverridesAdapter,
  type MemberRolesAdapter,
  type ProfileNamesReader,
  type ProfileSummariesReader,
  type ModerationAdapter,
  type ChannelMessagesWithHistoryAdapter,
  type InvitationsAdapter,
  type UnreadAdapter,
  type VoicePresenceAdapter,
  type InvitationRedemption,
  type OwnershipTransfersAdapter,
  type MessageSearchReader,
  type UserBlocksAdapter,
  type TwoFactorAdapter,
} from '@discordia/shared';
import { AuthScreen } from './features/auth/AuthScreen';
import { RegisterScreen } from './features/auth/RegisterScreen';
import {
  consumeRecoveryCredentials,
  consumeInvitationToken,
  routeFromPathname,
  type AuthRoute,
} from './features/auth/routing';
import { ProfileScreen } from './features/profile/ProfileScreen';
import { ServersScreen } from './features/servers/ServersScreen';
import {
  AndroidInvitationLink,
  JoinInvitationScreen,
} from './features/servers/JoinInvitationScreen';
import './styles.css';
import { useRegistrationDashboardReveal } from './features/auth/RegistrationEnergy';

type AppProps = Readonly<{
  login: LoginHandler;
  googleLogin?: GoogleLoginHandler;
  userBlocksAdapter?: UserBlocksAdapter;
  register: RegisterHandler;
  logout: LogoutHandler;
  refreshSession: RefreshSessionHandler;
  recoveryAdapter: PasswordRecoveryAdapter;
  profileReader?: ProfileReader;
  profileUpdater?: ProfileUpdater;
  serversAdapter?: ServersAdapter;
  rolesAdapter: RolesAdapter & RoleMembersAdapter;
  channelRoleOverridesAdapter?: ChannelRoleOverridesAdapter;
  roleMemberNamesReader?: ProfileNamesReader;
  /** Stable current-member Gateway adapter; the name reader uses the same origin. */
  memberRolesAdapter?: RolesAdapter & MemberRolesAdapter;
  profileNamesReader?: ProfileNamesReader;
  profileSummariesReader?: ProfileSummariesReader;
  moderationAdapter?: ModerationAdapter;
  messagesAdapter: ChannelMessagesWithHistoryAdapter;
  invitationsAdapter?: InvitationsAdapter;
  unreadAdapter?: UnreadAdapter;
  voicePresenceAdapter?: VoicePresenceAdapter;
  redeemInvitation?: InvitationRedemption;
  initialInviteToken?: string;
  ownershipTransfersAdapter?: OwnershipTransfersAdapter;
  messageSearchReader?: MessageSearchReader;
  twoFactorAdapter?: TwoFactorAdapter;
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
  function openServer(id: string) {
    window.history.replaceState(
      null,
      '',
      `/home#server/${encodeURIComponent(id)}`,
    );
    setRoute('/home');
  }
  function openProfile() {
    window.history.pushState(
      { profileOverlay: true },
      '',
      '/profile#edit-profile',
    );
    setRoute('/profile');
  }
  function closeProfile() {
    if (window.history.state?.profileOverlay) window.history.back();
    else navigate('/home', true);
  }
  return { route, navigate, openServer, openProfile, closeProfile };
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
  googleLogin,
  userBlocksAdapter,
  register,
  logout,
  refreshSession,
  recoveryAdapter,
  profileReader,
  profileUpdater,
  serversAdapter,
  rolesAdapter,
  channelRoleOverridesAdapter,
  roleMemberNamesReader,
  memberRolesAdapter,
  profileNamesReader,
  profileSummariesReader,
  moderationAdapter,
  messagesAdapter,
  invitationsAdapter,
  unreadAdapter,
  voicePresenceAdapter,
  redeemInvitation,
  initialInviteToken,
  ownershipTransfersAdapter,
  messageSearchReader,
  twoFactorAdapter,
}: AppProps) {
  const [profileRevision, setProfileRevision] = useState(0);
  const { coordinator } = useServerMetadataSession();
  const summaryUpdater = useMemo<ProfileUpdater | undefined>(
    () =>
      profileUpdater &&
      (async (input) => {
        const profile = await profileUpdater(input);
        refreshProfileSummaries(true);
        setProfileRevision((revision) => revision + 1);
        return profile;
      }),
    [profileUpdater],
  );
  const { route, navigate, openServer, openProfile, closeProfile } =
    useNavigation();
  const { phase, cancel } = useRegistrationDashboardReveal();
  useEffect(() => {
    if (phase !== 'idle' && route !== '/register' && route !== '/home')
      cancel();
  }, [route, phase, cancel]);
  const [inviteToken, setInviteToken] = useState(
    () => initialInviteToken ?? consumeInvitationToken(),
  );
  const inviteSession = useRef<string | undefined>(undefined);
  const [recoveryCredentials] = useState<RecoveryCredentials | undefined>(() =>
    consumeRecoveryCredentials(),
  );
  const auth = useSessionLifecycle(logout, refreshSession, navigate);
  // Refresh account presentation after every successful save, including avatar-only
  // edits. Changing the reader retires stale reads without rekeying voice owners.
  const displayName = auth.user?.displayName;
  const workspaceProfileReader = useMemo<ProfileReader | undefined>(
    () =>
      profileReader &&
      ((user) =>
        profileReader({
          ...user,
          displayName: displayName ?? user.displayName,
        })),
    [profileReader, displayName, profileRevision],
  );
  // Keep only presentation navigation across Profile; a different login must
  // never inherit another session's selected community.
  const workspace = useRef<{ session?: string; server?: string }>({});
  if (workspace.current.session !== auth.sessionKey)
    workspace.current = { session: auth.sessionKey };
  const availableInvite =
    inviteToken &&
    (inviteSession.current === undefined ||
      inviteSession.current === auth.sessionKey)
      ? inviteToken
      : undefined;
  useEffect(() => {
    if (
      availableInvite &&
      auth.user &&
      auth.sessionKey &&
      !inviteSession.current
    )
      inviteSession.current = auth.sessionKey;
  }, [availableInvite, auth.user, auth.sessionKey]);
  function leaveInvite() {
    setInviteToken(undefined);
    navigate(auth.user ? '/home' : '/login', true);
  }
  if (route === '/invite' && auth.user && availableInvite && redeemInvitation) {
    return (
      <JoinInvitationScreen
        key={auth.sessionKey}
        token={availableInvite}
        redeem={redeemInvitation}
        onJoined={(id) => {
          // Retry the current owner read; stale list data cannot restore access.
          coordinator?.retry(id);
          setInviteToken(undefined);
          openServer(id);
        }}
        onCancel={leaveInvite}
        onLogin={() => {
          setInviteToken(undefined);
          navigate('/login');
        }}
      />
    );
  }
  if (route === '/invite' && !availableInvite) {
    return (
      <main className="auth-shell invite-shell">
        <section className="auth-card invite-card">
          <h1>Invitación no válida</h1>
          <p>El enlace está incompleto o ya no está disponible.</p>
          <div className="invite-actions">
            <button
              onClick={() => navigate(auth.user ? '/home' : '/login', true)}
            >
              Continuar
            </button>
          </div>
        </section>
      </main>
    );
  }
  if (route === '/invite' && auth.user && !redeemInvitation) {
    return (
      <main className="auth-shell invite-shell">
        <section className="auth-card invite-card">
          <h1>Invitación no disponible</h1>
          <p>No pudimos abrir esta invitación ahora.</p>
          <div className="invite-actions">
            <button onClick={leaveInvite}>Mis servidores</button>
          </div>
        </section>
      </main>
    );
  }
  if ((route === '/home' || route === '/profile') && auth.user) {
    const authenticatedWorkspace = (
      <>
        <ServersScreen
          active={route === '/home'}
          key={`workspace:${auth.sessionKey}`}
          user={auth.user}
          initialServerId={workspace.current.server}
          rememberServer={(id) => {
            workspace.current.server = id;
          }}
          refreshSession={refreshSession}
          profile={openProfile}
          profileReader={workspaceProfileReader}
          logout={() => void auth.logOut()}
          logoutBusy={auth.busy}
          logoutError={auth.error}
          adapter={serversAdapter}
          rolesAdapter={rolesAdapter}
          channelRoleOverridesAdapter={channelRoleOverridesAdapter}
          roleMemberNamesReader={roleMemberNamesReader}
          memberRolesAdapter={memberRolesAdapter}
          profileNamesReader={profileNamesReader}
          profileSummariesReader={profileSummariesReader}
          moderationAdapter={moderationAdapter}
          messagesAdapter={messagesAdapter}
          invitationsAdapter={invitationsAdapter}
          unreadAdapter={unreadAdapter}
          voicePresenceAdapter={voicePresenceAdapter}
          ownershipTransfersAdapter={ownershipTransfersAdapter}
          messageSearchReader={messageSearchReader}
        />
        <ProfileScreen
          key={`profile:${auth.sessionKey}`}
          open={route === '/profile'}
          onBack={closeProfile}
          initialEditing={window.location.hash === '#edit-profile'}
          reader={profileReader}
          updater={summaryUpdater}
          profileNamesReader={profileNamesReader}
          sessionKey={auth.sessionKey}
          twoFactorAdapter={twoFactorAdapter}
        />
      </>
    );
    // Keep session-scoped blocking state inside the authenticated workspace.
    // Its resets must not retire authentication or the pending login navigation.
    return userBlocksAdapter ? (
      <UserBlocksProvider adapter={userBlocksAdapter}>
        {authenticatedWorkspace}
      </UserBlocksProvider>
    ) : (
      authenticatedWorkspace
    );
  }
  const authRoute = route === '/home' || route === '/invite' ? '/login' : route;
  const authNavigate = (next: AuthRoute, replace = false) =>
    navigate(next === '/home' && availableInvite ? '/invite' : next, replace);
  let screen = (
    <AuthScreen
      login={login}
      googleLogin={googleLogin}
      navigate={authNavigate}
    />
  );
  if (authRoute === '/register') {
    screen = (
      <RegisterScreen
        navigate={authNavigate}
        register={register}
        dashboardDestination={!availableInvite}
      />
    );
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
    <main className="auth-shell">
      <aside aria-label="Presentación de Discordia" className="auth-pitch">
        <p className="auth-pitch__eyebrow">Tu comunidad, en un solo lugar</p>
        <h2>Volvé a la conversación.</h2>
        <p>Campañas, partidas y amigos te esperan en Discordia.</p>
        {route === '/invite' && availableInvite && (
          <>
            <p>Iniciá sesión para confirmar tu ingreso al servidor.</p>
            <AndroidInvitationLink token={availableInvite} />
            <button className="text-link" onClick={leaveInvite} type="button">
              Cancelar invitación
            </button>
          </>
        )}
      </aside>
      {screen}
    </main>
  );
}
