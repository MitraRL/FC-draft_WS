import { describe, expect, it } from 'vitest';
import { soundEngine } from '../src/engine/soundEngine';

describe('soundEngine — Web Audio API движок', () => {
  it('безопасно работает в среде без AudioContext и корректно управляет mute и громкостью', () => {
    const initialMuted = soundEngine.isMuted();

    soundEngine.setMuted(false);
    expect(soundEngine.isMuted()).toBe(false);
    expect(soundEngine.toggleMute()).toBe(true);
    expect(soundEngine.isMuted()).toBe(true);
    soundEngine.setMuted(initialMuted);

    soundEngine.setVolume(1.5);
    expect(soundEngine.getVolume()).toBe(1);
    soundEngine.setVolume(-0.5);
    expect(soundEngine.getVolume()).toBe(0);
    soundEngine.setVolume(0.6);
    expect(soundEngine.getVolume()).toBe(0.6);

    // Все игровые звуки должны вызываться безопасно без исключений даже без window.AudioContext
    expect(() => soundEngine.playPick()).not.toThrow();
    expect(() => soundEngine.playBan()).not.toThrow();
    expect(() => soundEngine.playYourTurn()).not.toThrow();
    expect(() => soundEngine.playPandora('GOOD')).not.toThrow();
    expect(() => soundEngine.playPandora('WEAK')).not.toThrow();
    expect(() => soundEngine.playTimerWarning(false)).not.toThrow();
    expect(() => soundEngine.playTimerWarning(true)).not.toThrow();
    expect(() => soundEngine.playClick()).not.toThrow();
  });
});
