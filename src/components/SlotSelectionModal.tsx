import { MapPin, X } from 'lucide-react';
import type { DraftCard, FormationPreset, PendingSlotSelection } from '@shared/types';
import { FutCard } from './FutCard';

export interface SlotSelectionModalProps {
  pending: PendingSlotSelection;
  card: DraftCard;
  formation: FormationPreset;
  onSelectSlot: (slotId: string) => void;
  onCancel: () => void;
}

/**
 * Модалка выбора слота на поле при пике мультипозиционного игрока (например, CDM/CAM или LW/RW).
 */
export function SlotSelectionModal({
  pending,
  card,
  formation,
  onSelectSlot,
  onCancel,
}: SlotSelectionModalProps) {
  const eligibleSlots = formation.slots.filter((slot) =>
    pending.eligibleSlotIds.includes(slot.slotId),
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-md"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-2xl rounded-3xl border border-violet-400/45 bg-slate-900/95 p-6 shadow-2xl backdrop-blur-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-violet-400/40 bg-violet-500/15 px-3 py-1 text-xs font-bold text-violet-200">
              <MapPin className="h-3.5 w-3.5" />
              Выбор позиции на поле
            </span>
            <h2 className="mt-2 text-lg font-extrabold text-white">
              Куда поставить {card.name}?
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {pending.isOutOfPosition
                ? 'Свободных родных позиций в раунде нет — выберите слот для постановки вне позиции (0 химии).'
                : `Карточка подходит на несколько позиций (${card.positions.join(' / ')}). Выберите слот на схеме.`}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-white/10 bg-white/5 p-1.5 text-slate-300 hover:bg-white/15"
            aria-label="Отмена"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 grid items-center gap-6 md:grid-cols-[240px_1fr]">
          <FutCard card={card} size="modal" />

          <div className="space-y-4">
            {/* Мини-поле с подсвеченными доступными слотами */}
            <div className="relative h-56 overflow-hidden rounded-2xl border border-emerald-400/25 bg-gradient-to-b from-[#0b271c] to-[#071812]">
              <svg
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 h-full w-full opacity-25"
              >
                <rect x="4" y="4" width="92" height="92" fill="none" stroke="#6ee7b7" strokeWidth="0.7" />
                <line x1="4" y1="50" x2="96" y2="50" stroke="#6ee7b7" strokeWidth="0.6" />
                <circle cx="50" cy="50" r="10" fill="none" stroke="#6ee7b7" strokeWidth="0.6" />
              </svg>

              {formation.slots.map((slot) => {
                const isEligible = pending.eligibleSlotIds.includes(slot.slotId);
                return (
                  <button
                    key={slot.slotId}
                    type="button"
                    disabled={!isEligible}
                    onClick={() => onSelectSlot(slot.slotId)}
                    style={{ left: `${slot.x}%`, top: `${slot.y}%` }}
                    className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-xl border px-2.5 py-1.5 text-xs font-extrabold transition ${
                      isEligible
                        ? 'z-10 scale-110 cursor-pointer border-violet-300 bg-violet-500 text-white shadow-[0_0_20px_rgba(139,92,246,0.85)] hover:scale-125 hover:bg-violet-400'
                        : 'cursor-default border-white/10 bg-black/45 text-slate-500 opacity-50'
                    }`}
                  >
                    {slot.label}
                  </button>
                );
              })}
            </div>

            {/* Быстрые кнопки выбора слота */}
            <div className="flex flex-wrap gap-2">
              {eligibleSlots.map((slot) => (
                <button
                  key={slot.slotId}
                  type="button"
                  onClick={() => onSelectSlot(slot.slotId)}
                  className="flex-1 rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-extrabold text-white shadow-lg shadow-violet-950/50 transition hover:bg-violet-400"
                >
                  Поставить на {slot.label}
                </button>
              ))}
              <button
                type="button"
                onClick={onCancel}
                className="rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-sm font-semibold text-slate-300 transition hover:bg-white/10"
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
