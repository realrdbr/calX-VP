import CalleIcon from './CalleIcon';
import ExtrasMenu from './ExtrasMenu';
import type { UserFeatures } from '../types';

interface Props {
  username: string;
  className?: string;
  onPinChange: () => void;
  onLogout?: () => void;
  pinLabel?: string;
  notice?: string;
  features?: UserFeatures;
}

export default function SettingsProfileCard({
  username,
  className,
  onPinChange,
  onLogout,
  pinLabel = 'PIN ändern',
  notice,
  features,
}: Props) {
  const classLabel = className?.trim() ? `Klasse ${className.trim()}` : 'Konto';
  return (
    <section className="calle-profile-card" aria-label="Profil">
      <div className="calle-profile-main">
        <span className="calle-profile-avatar" aria-hidden="true">
          <CalleIcon name="user" />
        </span>
        <div className="calle-profile-text">
          <strong>{username}</strong>
          <span>{classLabel}</span>
        </div>
        <div className="extras-profile-slot">
          <ExtrasMenu username={username} variant="compact" features={features} />
        </div>
      </div>
      <div className="calle-profile-actions">
        <button type="button" className="calle-profile-btn" onClick={onPinChange}>
          <CalleIcon name="lock" />
          {pinLabel}
        </button>
        {onLogout && (
          <button type="button" className="calle-profile-btn is-logout" onClick={onLogout}>
            <CalleIcon name="logout" />
            Abmelden
          </button>
        )}
      </div>
      {notice && <p className="calle-profile-notice" role="status">{notice}</p>}
    </section>
  );
}
