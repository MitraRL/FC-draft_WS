import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import {
  checkAndAutoReloadIfOutdated,
  registerImageCacheServiceWorker,
  unregisterStaleServiceWorkers,
} from './utils/cacheBust';
import './index.css';

// Автоочистка устаревших SW, регистрация image-only CacheFirst SW и автосброс кэша при новой сборке
if (typeof window !== 'undefined' && !(window as Window & { electronBridge?: unknown }).electronBridge) {
  void unregisterStaleServiceWorkers().then(() => registerImageCacheServiceWorker());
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
