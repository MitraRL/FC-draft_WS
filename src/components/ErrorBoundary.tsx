import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
  onError?: (message: string) => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Корневой предохранитель интерфейса веб-клиента (гость 1v1, наблюдатель ?watch= и Electron):
 * вместо белого экрана показывает понятную плашку с текстом ошибки и кнопками восстановления.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public override state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  public static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error
        ? error.message || error.name
        : typeof error === 'string'
          ? error
          : 'Непредвиденная ошибка интерфейса.';
    return {
      hasError: true,
      errorMessage: message,
    };
  }

  public override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('[ErrorBoundary] Необработанная ошибка рендера:', error, info.componentStack);
    const msg =
      error instanceof Error
        ? `${error.name}: ${error.message}`
        : typeof error === 'string'
          ? error
          : 'Непредвиденная ошибка рендера.';
    this.props.onError?.(msg);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  private handleReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  public override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-[radial-gradient(ellipse_at_top_left,_rgba(244,63,94,0.16),_transparent_42%),radial-gradient(ellipse_at_top_right,_rgba(56,189,248,0.16),_transparent_42%),#080c16] px-4 py-8 text-slate-100">
        <div
          role="alert"
          className="w-full max-w-lg rounded-3xl border border-rose-400/35 bg-white/[0.04] p-7 text-center shadow-2xl backdrop-blur-2xl"
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-400/40 bg-amber-500/15 text-amber-300">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-lg font-extrabold text-white">
            Произошла ошибка отображения
          </h1>
          <p className="mt-1.5 text-xs text-slate-300">
            Не волнуйтесь: прогресс матча хранится у хоста. Нажмите кнопку ниже, чтобы
            переподключиться к комнате и обновить состояние.
          </p>
          {this.state.errorMessage && (
            <pre className="mt-4 max-h-32 overflow-auto rounded-xl border border-white/10 bg-slate-950/80 px-3 py-2 text-left font-mono text-[11px] text-rose-200 whitespace-pre-wrap break-words">
              {this.state.errorMessage}
            </pre>
          )}
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-2 rounded-xl bg-sky-400 px-5 py-2.5 text-sm font-extrabold text-slate-950 transition hover:bg-sky-300"
            >
              <RefreshCw className="h-4 w-4" />
              Переподключиться / Обновить
            </button>
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-white/10"
            >
              <RotateCcw className="h-4 w-4" />
              Повторить рендер
            </button>
          </div>
        </div>
      </div>
    );
  }
}
