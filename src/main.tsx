import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import {
  checkAndAutoReloadIfOutdated,
  unregisterStaleServiceWorkers,
} from './utils/cacheBust';
import './index.css';

// Автоочистка старых Service Worker и однократный автосброс кэша GitHub Pages (без Ctrl+F5 / Инкогнито)
if (typeof window !== 'undefined' && !(window as Window & { electronBridge?: unknown }).electronBridge) {
  void unregisterStaleServiceWorkers();
  void checkAndAutoReloadIfOutdated();
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Не найден корневой элемент #root');
}

createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
