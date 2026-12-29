import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { init } from '@telegram-apps/sdk-react';
import './index.css';
import App from './App.tsx';

// Safe to fail outside Telegram; useAuth reports that case to the user.
try {
  init();
} catch {
  console.warn('[tg] not running inside Telegram');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
