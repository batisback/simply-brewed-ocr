// Sends /api requests to the local server, or to the in-browser back end on
// the static website. Paths are relative so the site works under /<repo>/.
import { STATIC } from './mode.js';

const local = STATIC ? import('./local-api.js') : null;

export async function apiFetch(path, opts) {
  return STATIC ? (await local).localFetch(path, opts) : fetch(path, opts);
}

export async function runImageUrl(runId) {
  return STATIC ? (await local).localImageUrl(runId) : `api/runs/${encodeURIComponent(runId)}/image`;
}
