import LegalLinks from './LegalLinks';

export default function PageLegalFooter({
  themeMode = 'system',
  className = '',
}: {
  themeMode?: 'light' | 'dark' | 'system';
  className?: string;
}) {
  return (
    <footer className={`page-legal-footer ${className}`.trim()}>
      <LegalLinks themeMode={themeMode} />
    </footer>
  );
}
