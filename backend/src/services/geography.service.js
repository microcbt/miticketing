import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from '../utils/http.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataPath = path.resolve(__dirname, '..', 'data', 'nigeria_lgas.json');

let cachedLocations = null;

export function nigeriaLocations() {
  if (!cachedLocations) {
    cachedLocations = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  }
  return cachedLocations;
}

export function isValidNigeriaLocation(region, lga, countryCode = 'NG') {
  if (!lga) {
    return true;
  }
  if (String(countryCode || '').toUpperCase() !== 'NG') {
    return false;
  }
  const locations = nigeriaLocations();
  const stateLgas = region ? locations[region] : null;
  return Array.isArray(stateLgas) && stateLgas.includes(lga);
}

export function validateNigeriaLocation(region, lga, countryCode = 'NG') {
  if (!isValidNigeriaLocation(region, lga, countryCode)) {
    throw new HttpError(422, 'Select an LGA belonging to the selected Nigerian state');
  }
}
