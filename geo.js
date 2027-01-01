// Builds the dropdown data: one small file of cities per country (GeoNames, via all-the-cities).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { countries } from 'countries-list';
const cities = createRequire(import.meta.url)('all-the-cities');
fs.mkdirSync('public/geo', { recursive: true });
fs.writeFileSync('public/geo/countries.json', JSON.stringify(Object.entries(countries).map(([code, c]) => [code, c.name]).sort((a, b) => a[1].localeCompare(b[1]))));
const by = Object.fromEntries(Object.keys(countries).map(c => [c, new Set()]));
for (const c of cities) by[c.country]?.add(c.name);
for (const [code, set] of Object.entries(by)) fs.writeFileSync(`public/geo/${code}.json`, JSON.stringify([...set].sort((a, b) => a.localeCompare(b))));
