// Loads config/poc-config.json plus the editable bank formats (config/banks.json).
// Private values (real deposit account numbers) go in config/local.json, which
// is never committed; its top-level keys replace those in poc-config.json.

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileBanks } from './lib/banks.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const BANKS_FILE = join(ROOT, 'config/banks.json');
const LOCAL_FILE = join(ROOT, 'config/local.json');

export function loadBanks() {
  return JSON.parse(readFileSync(BANKS_FILE, 'utf8'));
}

/** `banksOverride` lets callers use a draft set of bank formats without saving it. */
export function loadConfig(banksOverride = null, { includeLocal = true } = {}) {
  const config = JSON.parse(readFileSync(join(ROOT, 'config/poc-config.json'), 'utf8'));
  if (includeLocal && existsSync(LOCAL_FILE)) Object.assign(config, JSON.parse(readFileSync(LOCAL_FILE, 'utf8')));
  const banks = banksOverride ?? loadBanks();
  config.banks = banks;
  config.bankRules = compileBanks(banks);
  return config;
}
