import { useState } from 'react';
import { AlertTriangle, Check, Copy } from 'lucide-react';

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback ниже
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function CopyDiagnosticsButton({
  getDiagnosticsReport,
  compact = false,
}: {
  getDiagnosticsReport?: () => string;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  if (!getDiagnosticsReport) return null;

  return (
    <button
      type="button"
      data-testid="copy-diagnostics-btn"
      onClick={() => {
        const text = getDiagnosticsReport();
        void copyTextToClipboard(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2200);
        });
      }}
      className={`inline-flex shrink-0 items-center gap-1 rounded-lg border border-rose-300/40 bg-rose-500/20 font-bold text-rose-100 transition hover:bg-rose-500/35 ${
        compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
      }`}
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
      <span>{copied ? 'Диагностика скопирована' : 'Скопировать диагностику'}</span>
    </button>
  );
}

export function CopyStatusButton({
  getShortStatusSummary,
  compact = false,
}: {
  getShortStatusSummary?: () => string;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  if (!getShortStatusSummary) return null;

  return (
    <button
      type="button"
      data-testid="copy-status-btn"
      onClick={() => {
        const text = getShortStatusSummary();
        void copyTextToClipboard(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2200);
        });
      }}
      className={`inline-flex shrink-0 items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-500/15 font-semibold text-sky-100 transition hover:bg-sky-500/30 ${
        compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
      }`}
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
      <span>{copied ? 'Статус скопирован' : 'Скопировать статус'}</span>
    </button>
  );
}

export function BuildMismatchBanner({
  isBuildMismatch,
  hostBuildId,
  clientBuildId,
  compact = false,
}: {
  isBuildMismatch?: boolean;
  hostBuildId?: string | null;
  clientBuildId?: string;
  compact?: boolean;
}) {
  if (!isBuildMismatch) return null;

  return (
    <div
      role="alert"
      data-testid="build-mismatch-banner"
      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/55 bg-amber-500/20 text-amber-100 backdrop-blur-xl ${
        compact ? 'px-3 py-1 text-xs' : 'px-4 py-2.5 text-sm'
      }`}
    >
      <div className="flex items-center gap-2 font-semibold">
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
        <span>Версия сайта устарела — нажмите Ctrl+F5</span>
      </div>
      <span className="font-mono text-[11px] text-amber-200/90">
        хост: build {hostBuildId || '?'} · сайт: build {clientBuildId || '?'}
      </span>
    </div>
  );
}
