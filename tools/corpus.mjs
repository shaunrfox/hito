// Gathers real names from npm packages (MIT and Apache 2.0) to build and test the
// letter model. Run `npm install` in a scratch folder first and pass its path.
import { createRequire } from 'node:module';
import { join } from 'node:path';

const hash = (s) => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return (h ^ (h >>> 13)) >>> 0;
};
const flat = (v) =>
  !v ? [] : Array.isArray(v) ? v : typeof v === 'object' ? Object.values(v).flatMap(flat) : [v];

/** One name in seven is held back. The model never sees it. */
export const isHeldOut = (name) => hash(name) % 7 === 0;

export const loadCorpus = (dir) => {
  const require = createRequire(join(dir, 'x.js'));
  const first = new Map(); // locale -> Set
  const last = new Map();
  const add = (map, key, names) => {
    const set = map.get(key) ?? map.set(key, new Set()).get(key);
    for (const n of names) {
      if (typeof n !== 'string') continue;
      const t = n.normalize('NFC').trim();
      if (t && !/[{}#\d]/.test(t)) set.add(t);
    }
  };
  for (const [key, locale] of Object.entries(require('@faker-js/faker').allLocales)) {
    if (!locale.person || key === 'en_BORK') continue;
    add(first, key, flat(locale.person.first_name));
    add(last, key, flat(locale.person.last_name));
  }
  add(first, 'en', require('@stdlib/datasets-female-first-names-en')());
  add(first, 'en', require('@stdlib/datasets-male-first-names-en')());
  add(last, 'en', flat(require('common-last-names').all).map((n) => n[0] + n.slice(1).toLowerCase()));
  return { first, last };
};
