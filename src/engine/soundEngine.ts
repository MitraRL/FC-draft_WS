const MUTE_STORAGE_KEY = 'fc27_draft_sound_muted';
const VOLUME_STORAGE_KEY = 'fc27_draft_sound_volume';

type WebAudioWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
};

/**
 * Мягкий студийный звуковой движок на чистом Web Audio API.
 * Все звуки проходят через фильтр нижних частот (BiquadFilter lowpass) и мягкий лимитер
 * (DynamicsCompressorNode) — без резких sawtooth-волн и дискомфорта в наушниках.
 */
class DraftSoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private muted: boolean;
  private volume: number;

  constructor() {
    this.muted = this.readBoolStorage(MUTE_STORAGE_KEY, false);
    this.volume = this.readNumberStorage(VOLUME_STORAGE_KEY, 0.38);
  }

  private readBoolStorage(key: string, fallback: boolean): boolean {
    if (typeof window === 'undefined') return fallback;
    try {
      const raw = window.localStorage.getItem(key);
      if (raw === null) return fallback;
      return raw === 'true';
    } catch {
      return fallback;
    }
  }

  private readNumberStorage(key: string, fallback: number): number {
    if (typeof window === 'undefined') return fallback;
    try {
      const raw = window.localStorage.getItem(key);
      if (raw === null) return fallback;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : fallback;
    } catch {
      return fallback;
    }
  }

  private ensureAudioGraph(): { ctx: AudioContext; destination: AudioNode } | null {
    if (this.muted || this.volume <= 0 || typeof window === 'undefined') {
      return null;
    }
    const AudioCtx = window.AudioContext ?? (window as WebAudioWindow).webkitAudioContext;
    if (!AudioCtx) {
      return null;
    }
    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.setValueAtTime(-16, this.ctx.currentTime);
        this.compressor.knee.setValueAtTime(24, this.ctx.currentTime);
        this.compressor.ratio.setValueAtTime(6, this.ctx.currentTime);
        this.compressor.attack.setValueAtTime(0.005, this.ctx.currentTime);
        this.compressor.release.setValueAtTime(0.12, this.ctx.currentTime);

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
        this.masterGain.connect(this.compressor);
        this.compressor.connect(this.ctx.destination);
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    if (this.masterGain) {
      this.masterGain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
    }
    return this.masterGain ? { ctx: this.ctx, destination: this.masterGain } : null;
  }

  private playFilteredTone(
    ctx: AudioContext,
    destination: AudioNode,
    options: {
      frequency: number;
      endFrequency?: number;
      type?: OscillatorType;
      cutoffHz?: number;
      startOffset?: number;
      attack?: number;
      duration: number;
      gain: number;
    },
  ): void {
    const startOffset = options.startOffset ?? 0;
    const attack = options.attack ?? 0.018;
    const now = ctx.currentTime + startOffset;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gainNode = ctx.createGain();

    osc.type = options.type ?? 'sine';
    osc.frequency.setValueAtTime(options.frequency, now);
    if (options.endFrequency !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(35, options.endFrequency),
        now + options.duration,
      );
    }

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(options.cutoffHz ?? 1400, now);
    filter.Q.setValueAtTime(0.7, now);

    const peak = Math.max(0.0001, options.gain);
    gainNode.gain.setValueAtTime(0.0001, now);
    gainNode.gain.linearRampToValueAtTime(peak, now + attack);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, now + options.duration);

    osc.connect(filter);
    filter.connect(gainNode);
    gainNode.connect(destination);

    osc.start(now);
    osc.stop(now + options.duration + 0.03);
  }

  /** Мягкий приглушённый перкуссионный шорох (для бархатного ощущения клика/бана) */
  private playSoftFilteredNoise(
    ctx: AudioContext,
    destination: AudioNode,
    options: {
      cutoffHz: number;
      duration: number;
      gain: number;
      startOffset?: number;
    },
  ): void {
    const startOffset = options.startOffset ?? 0;
    const now = ctx.currentTime + startOffset;
    const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * options.duration));
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i += 1) {
      const env = 1 - i / sampleCount;
      channel[i] = (Math.random() * 2 - 1) * env * env;
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(options.cutoffHz, now);
    filter.Q.setValueAtTime(1.1, now);

    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(Math.max(0.0001, options.gain), now);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, now + options.duration);

    src.connect(filter);
    filter.connect(gainNode);
    gainNode.connect(destination);

    src.start(now);
    src.stop(now + options.duration + 0.02);
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(MUTE_STORAGE_KEY, String(muted));
      } catch {
        // Игнорируем ограничения хранилища
      }
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(value: number): void {
    const clamped = Math.max(0, Math.min(1, value));
    this.volume = clamped;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(clamped, this.ctx.currentTime);
    }
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(VOLUME_STORAGE_KEY, String(clamped));
      } catch {
        // Игнорируем ограничения хранилища
      }
    }
  }

  /** Мягкий стеклянно-маримбовый звук подтверждения пика (приятный, воздушный) */
  public playPick(): void {
    const graph = this.ensureAudioGraph();
    if (!graph) return;
    this.playFilteredTone(graph.ctx, graph.destination, {
      frequency: 440, // A4
      type: 'sine',
      cutoffHz: 1500,
      startOffset: 0,
      attack: 0.012,
      duration: 0.16,
      gain: 0.22,
    });
    this.playFilteredTone(graph.ctx, graph.destination, {
      frequency: 659.25, // E5
      type: 'sine',
      cutoffHz: 1600,
      startOffset: 0.055,
      attack: 0.014,
      duration: 0.24,
      gain: 0.2,
    });
  }

  /**
   * Полностью переработанный звук бана: мягкий, глухой бархатный «тап»
   * без резких гармоник (чистый sine + сильный lowpass 260 Гц + тихий матовый клик).
   */
  public playBan(): void {
    const graph = this.ensureAudioGraph();
    if (!graph) return;
    // Глубокий мягкий спад (как закрытие фишки в меню EA FC)
    this.playFilteredTone(graph.ctx, graph.destination, {
      frequency: 148,
      endFrequency: 66,
      type: 'sine',
      cutoffHz: 260,
      startOffset: 0,
      attack: 0.01,
      duration: 0.13,
      gain: 0.26,
    });
    // Очень тихий глухой матовый щелчок для тактильности
    this.playSoftFilteredNoise(graph.ctx, graph.destination, {
      cutoffHz: 340,
      duration: 0.045,
      gain: 0.055,
      startOffset: 0,
    });
  }

  /** Спокойный, ненавязчивый сигнал «Твой ход!» */
  public playYourTurn(): void {
    const graph = this.ensureAudioGraph();
    if (!graph) return;
    this.playFilteredTone(graph.ctx, graph.destination, {
      frequency: 523.25, // C5
      type: 'sine',
      cutoffHz: 1400,
      startOffset: 0,
      attack: 0.018,
      duration: 0.18,
      gain: 0.14,
    });
    this.playFilteredTone(graph.ctx, graph.destination, {
      frequency: 659.25, // E5
      type: 'sine',
      cutoffHz: 1500,
      startOffset: 0.09,
      attack: 0.018,
      duration: 0.26,
      gain: 0.15,
    });
  }

  /** Тёплый бархатный аккорд открытия Ящика Пандоры */
  public playPandora(outcome: 'GOOD' | 'WEAK' = 'GOOD'): void {
    const graph = this.ensureAudioGraph();
    if (!graph) return;

    if (outcome === 'GOOD') {
      // Мягкое мажорное арпеджио Cmaj9 на чистых sine-волнах
      const notes = [261.63, 392.0, 493.88, 587.33, 659.25];
      notes.forEach((freq, idx) => {
        this.playFilteredTone(graph.ctx, graph.destination, {
          frequency: freq,
          type: 'sine',
          cutoffHz: 1700,
          startOffset: idx * 0.075,
          attack: 0.025,
          duration: 0.5,
          gain: 0.15,
        });
      });
    } else {
      // Приглушённый мягкий минорный спад (без дребезжания)
      const notes = [293.66, 261.63, 220.0];
      notes.forEach((freq, idx) => {
        this.playFilteredTone(graph.ctx, graph.destination, {
          frequency: freq,
          type: 'sine',
          cutoffHz: 800,
          startOffset: idx * 0.1,
          attack: 0.02,
          duration: 0.32,
          gain: 0.16,
        });
      });
    }
  }

  /** Тихий тактильный тик таймера (< 1 мин) или мягкий двойной низкий сигнал на 00:00 */
  public playTimerWarning(expired = false): void {
    const graph = this.ensureAudioGraph();
    if (!graph) return;

    if (expired) {
      this.playFilteredTone(graph.ctx, graph.destination, {
        frequency: 260,
        endFrequency: 196,
        type: 'sine',
        cutoffHz: 500,
        startOffset: 0,
        attack: 0.015,
        duration: 0.22,
        gain: 0.18,
      });
      this.playFilteredTone(graph.ctx, graph.destination, {
        frequency: 196,
        endFrequency: 165,
        type: 'sine',
        cutoffHz: 420,
        startOffset: 0.18,
        attack: 0.015,
        duration: 0.28,
        gain: 0.16,
      });
      return;
    }

    this.playFilteredTone(graph.ctx, graph.destination, {
      frequency: 520,
      endFrequency: 460,
      type: 'sine',
      cutoffHz: 900,
      startOffset: 0,
      attack: 0.008,
      duration: 0.06,
      gain: 0.09,
    });
  }

  /** Едва заметный матовый клик для Undo/Redo и тумблеров */
  public playClick(): void {
    const graph = this.ensureAudioGraph();
    if (!graph) return;
    this.playFilteredTone(graph.ctx, graph.destination, {
      frequency: 360,
      endFrequency: 420,
      type: 'sine',
      cutoffHz: 850,
      startOffset: 0,
      attack: 0.006,
      duration: 0.045,
      gain: 0.08,
    });
  }
}

export const soundEngine = new DraftSoundEngine();
