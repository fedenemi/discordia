import type { ReactNode } from 'react';

import { BrandMark } from './BrandMark';

export function AuthCard({
  children,
  subtitle,
  title,
}: Readonly<{ children: ReactNode; subtitle: string; title: string }>) {
  return (
    <section aria-labelledby="auth-title" className="auth-card">
      <div className="auth-card__heading">
        <BrandMark />
        {title !== 'DISCORDIA' && <p className="brand-name">Discordia</p>}
        <h1
          aria-label={title === 'DISCORDIA' ? 'Discordia' : undefined}
          id="auth-title"
        >
          {title}
        </h1>
        <p>{subtitle}</p>
      </div>
      {children}
    </section>
  );
}
