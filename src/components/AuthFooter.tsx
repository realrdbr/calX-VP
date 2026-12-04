import LegalLinks from './LegalLinks';
import { KALENDER_URL } from '../lib/externalLinks';

export default function AuthFooter() {

  return (
    <>
      <footer className="auth-footer">
        <div>
          <LegalLinks />

          <a href={KALENDER_URL}>calle</a>
        </div>
      </footer>

    </>
  );
}
