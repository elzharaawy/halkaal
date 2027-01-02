import { describe, expect, it } from 'vitest';
import { chosenStation } from './api';

describe('a screen set to one kitchen', () => {
  it('still shows that kitchen after a reload', () => {
    localStorage.clear();
    // A new screen has none: it begins on the start page.
    expect(chosenStation.get()).toBeNull();
    chosenStation.set('grill');
    expect(chosenStation.get()).toBe('grill');
    localStorage.clear();
  });
});
