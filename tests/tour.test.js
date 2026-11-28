import { describe, expect, it } from 'vitest';
import { hasSeenTour, markTourSeen, shouldAutoStartTour, TOURS } from '../src/ui/tour.js';
import { icons } from '../src/ui/icons.js';

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = String(v);
    },
    data,
  };
}

describe('onboarding tour', () => {
  const alice = { sub: 'alice' };
  const bob = { sub: 'bob' };

  it('auto-starts once per user and screen, then stays dismissed', () => {
    const storage = memoryStorage();
    expect(shouldAutoStartTour(alice, 'globe', storage)).toBe(true);
    markTourSeen(alice, 'globe', storage);
    expect(hasSeenTour(alice, 'globe', storage)).toBe(true);
    expect(shouldAutoStartTour(alice, 'globe', storage)).toBe(false);
    // Other screens and other users still get their first-run tour.
    expect(shouldAutoStartTour(alice, 'connect', storage)).toBe(true);
    expect(shouldAutoStartTour(bob, 'globe', storage)).toBe(true);
  });

  it('never auto-starts without a signed-in profile or for unknown screens', () => {
    const storage = memoryStorage();
    expect(shouldAutoStartTour(null, 'globe', storage)).toBe(false);
    expect(shouldAutoStartTour(alice, 'landing', storage)).toBe(false);
  });

  it('survives corrupt or unavailable storage', () => {
    expect(shouldAutoStartTour(alice, 'globe', memoryStorage({ 'wib:tour:v1': '{not json' }))).toBe(true);
    const throwing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceeded');
      },
    };
    expect(() => markTourSeen(alice, 'globe', throwing)).not.toThrow();
  });

  it('only references icons that exist and ends with the replay hint', () => {
    for (const [view, steps] of Object.entries(TOURS)) {
      for (const step of steps) {
        expect(icons[step.icon], `${view}: ${step.title}`).toBeTruthy();
        expect(step.title && step.text).toBeTruthy();
      }
      expect(steps.at(-1).target).toContain('[data-act="tour"]');
    }
  });
});
