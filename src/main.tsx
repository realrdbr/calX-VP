import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {applyUiPreferencesToDocument, readUiPreferencesForRoute} from './lib/uiPreferences';

// Darstellungseinstellungen aus dem Cookie sofort vor dem ersten Rendern setzen.
applyUiPreferencesToDocument(readUiPreferencesForRoute(window.location.pathname));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
