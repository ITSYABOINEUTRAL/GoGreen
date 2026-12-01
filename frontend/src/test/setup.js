import '@testing-library/jest-dom';
import { expect } from 'vitest';
import { toHaveNoViolations } from 'jest-axe';
import { TextEncoder as NodeTextEncoder } from 'node:util';
import '../i18n/index.js'; // ensure i18n is initialized

// Enables `expect(await axe(container)).toHaveNoViolations()` in every test file.
expect.extend(toHaveNoViolations);

// jsdom owns Uint8Array inside its realm, while Node's TextEncoder returns a
// Uint8Array from Node's realm. Keep esbuild's cross-realm invariant intact.
globalThis.TextEncoder = class TestTextEncoder extends NodeTextEncoder {
  encode(input = '') {
    return Uint8Array.from(super.encode(input));
  }
};

if (typeof globalThis.EventSource === 'undefined') {
  globalThis.EventSource = class {
    constructor() {
      this.onmessage = null;
      this.onopen = null;
      this.onerror = null;
    }
    close() {}
  };
}

if (typeof globalThis.IntersectionObserver === 'undefined') {
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
