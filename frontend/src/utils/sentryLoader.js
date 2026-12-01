export async function loadSentry() {
  const packageName = '@sentry/react';
  return import(/* @vite-ignore */ packageName);
}
