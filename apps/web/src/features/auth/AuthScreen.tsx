import {
  invitationAppLink,
  type GoogleLoginHandler,
  type LoginHandler,
  type PasswordRecoveryAdapter,
  type RecoveryCredentials,
  type RegisterHandler,
} from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';

import { Logo } from '../../design/Logo';
import { popIn } from '../../design/motion';
import { AppHandoff } from './AppHandoff';
import { LoginView } from './LoginView';
import { RecoveryView, ResetView } from './RecoveryViews';
import { RegisterView } from './RegisterView';
import './auth.css';

export type AuthServices = {
  login: LoginHandler;
  register: RegisterHandler;
  recovery: PasswordRecoveryAdapter;
  /** Absent when no Google client is configured; the button is then hidden. */
  googleLogin?: GoogleLoginHandler;
};

export type AuthView = 'login' | 'register' | 'recovery' | 'reset';

const LEADS: Record<AuthView, string> = {
  login: '¡Qué bueno verte de nuevo!',
  register: 'Creá tu cuenta en un minuto',
  recovery: 'Recuperá el acceso a tu cuenta',
  reset: 'Elegí una contraseña nueva',
};

type AuthScreenProps = {
  services: AuthServices;
  /** Why sign-in is showing when the session ended on its own (it expired). */
  notice?: string;
  /** Proof read from a recovery link; opens the reset view directly. */
  resetCredentials?: RecoveryCredentials;
  /** An invitation waiting for a login; an Android browser may hand it to the app. */
  invitationToken?: string;
};

/**
 * Signed-out frame: the animated backdrop, the card and the switch between
 * sign-in, registration and the two recovery steps. Each view owns one shared
 * form hook, so validation, admission and error text are identical on Android.
 */
export function AuthScreen({
  services,
  notice,
  resetCredentials,
  invitationToken,
}: AuthScreenProps) {
  const [view, setView] = useState<AuthView>(
    resetCredentials ? 'reset' : 'login',
  );

  function content() {
    if (view === 'register') {
      return <RegisterView register={services.register} onNavigate={setView} />;
    }
    if (view === 'recovery') {
      return <RecoveryView adapter={services.recovery} onNavigate={setView} />;
    }
    if (view === 'reset' && resetCredentials) {
      return (
        <ResetView
          adapter={services.recovery}
          credentials={resetCredentials}
          onNavigate={setView}
        />
      );
    }
    return (
      <LoginView
        login={services.login}
        googleLogin={services.googleLogin}
        notice={notice}
        onNavigate={setView}
      />
    );
  }

  return (
    <div className="auth">
      <div className="auth__backdrop" aria-hidden="true" />
      <motion.main
        className="auth__card"
        variants={popIn}
        initial="hidden"
        animate="visible"
      >
        <div className="auth__brand">
          <Logo className="auth__logo" size={36} />
          <h1>Discordia</h1>
        </div>
        <p className="auth__lead">{LEADS[view]}</p>
        {/* Keyed views let one leave before the next enters. */}
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={view}
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -16 }}
            transition={{ duration: 0.16 }}
          >
            {content()}
          </motion.div>
        </AnimatePresence>
        {invitationToken && view !== 'reset' ? (
          <p className="auth__handoff">
            <AppHandoff href={invitationAppLink(invitationToken)}>
              Abrir la invitación en la app de Android
            </AppHandoff>
          </p>
        ) : null}
      </motion.main>
    </div>
  );
}
