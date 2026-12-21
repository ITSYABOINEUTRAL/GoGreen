const KEYS = ["search", "category", "minPrice", "maxPrice", "grade", "available"];
const finite = (value) => value !== "" && Number.isFinite(Number(value));

export function parseMarketplaceUrl(search) {
  const params = new URLSearchParams(search);
  const state = {};
  for (const key of KEYS) {
    const value = params.get(key);
    if (value == null) continue;
    if ((key === "minPrice" || key === "maxPrice") && finite(value)) state[key] = Number(value);
    else if (key === "available" && ["true", "false"].includes(value)) state[key] = value === "true";
    else if (["search", "category", "grade"].includes(key) && value.length <= 100) state[key] = value;
  }
  return state;
}

export function serializeMarketplaceUrl(currentSearch, state) {
  const params = new URLSearchParams(currentSearch);
  for (const key of KEYS) params.delete(key);
  for (const key of KEYS) {
    const value = state[key];
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  }
  return params.toString();
}
