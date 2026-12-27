import React from 'react';

/**
 * SVG pattern definitions for bar charts. Each series uses a different pattern
 * so the chart can be read without relying on colour.
 */
export default function ChartPatternDefs({ idPrefix }) {
  return (
    <defs>
      <pattern id={`${idPrefix}-pattern-0`} patternUnits="userSpaceOnUse" width="8" height="8">
        <rect width="8" height="8" fill="#2d6a4f" />
        <circle cx="2" cy="2" r="1.2" fill="#fff" />
        <circle cx="6" cy="6" r="1.2" fill="#fff" />
      </pattern>
      <pattern id={`${idPrefix}-pattern-1`} patternUnits="userSpaceOnUse" width="8" height="8">
        <rect width="8" height="8" fill="#1d4ed8" />
        <path d="M0 8 L8 0" stroke="#fff" strokeWidth="2" />
      </pattern>
      <pattern id={`${idPrefix}-pattern-2`} patternUnits="userSpaceOnUse" width="8" height="8">
        <rect width="8" height="8" fill="#b45309" />
        <path d="M0 0 H8 M0 4 H8 M0 8 H8" stroke="#fff" strokeWidth="1" />
      </pattern>
      <pattern id={`${idPrefix}-pattern-3`} patternUnits="userSpaceOnUse" width="8" height="8">
        <rect width="8" height="8" fill="#7c3aed" />
        <path d="M0 8 L8 0 M0 0 L8 8" stroke="#fff" strokeWidth="1" />
      </pattern>
    </defs>
  );
}
