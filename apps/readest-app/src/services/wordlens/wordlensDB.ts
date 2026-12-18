import { GlossOccurrence } from './types';

const DB_NAME_PREFIX = 'readest-wordlens-';
const STORE_NAME = 'section_glosses';
const DB_VERSION = 1;
const CACHE_SCHEMA = 'v3';

/** Strip the per-open `-${uniqueId()}` suffix from `bookKey` so caches persist across re-entering a book. */
export const toStableBookHash = (bookKey: string): string => bookKey.split('-')[0] || bookKey;

export interface SectionGlossData {
  sectionKey: string;
  bookKey: string;
  level: number;
  occurrences: GlossOccurrence[];
  updatedAt: number;
}

class WordLensDB {
  private dbs = new Map<string, IDBDatabase>();

  private async openDB(bookKey: string): Promise<IDBDatabase> {
    const hash = toStableBookHash(bookKey);
    if (this.dbs.has(hash)) return this.dbs.get(hash)!;

    return new Promise((resolve, reject) => {
      const dbName = `${DB_NAME_PREFIX}${hash}`;
      const request = indexedDB.open(dbName, DB_VERSION);

      request.onerror = () => reject(request.error);

      request.onupgradeneeded = (e) => {
        const db = (e.target as IDBOpenDBRequest).result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'sectionKey' });
          store.createIndex('level', 'level', { unique: false });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        this.dbs.set(hash, db);
        resolve(db);
      };
    });
  }

  async getSectionGlosses(
    bookKey: string,
    sectionKey: string,
    level: number,
  ): Promise<GlossOccurrence[] | null> {
    try {
      const hash = toStableBookHash(bookKey);
      const db = await this.openDB(hash);
      return new Promise((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const fullKey = `${CACHE_SCHEMA}::${hash}::${sectionKey}::${level}`;
        const req = store.get(fullKey);

        req.onsuccess = () => {
          const data = req.result as SectionGlossData | undefined;
          resolve(data ? data.occurrences : null);
        };
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  }

  async saveSectionGlosses(
    bookKey: string,
    sectionKey: string,
    level: number,
    occurrences: GlossOccurrence[],
  ): Promise<void> {
    try {
      const hash = toStableBookHash(bookKey);
      const db = await this.openDB(hash);
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const fullKey = `${CACHE_SCHEMA}::${hash}::${sectionKey}::${level}`;
        const entry: SectionGlossData = {
          sectionKey: fullKey,
          bookKey: hash,
          level,
          occurrences,
          updatedAt: Date.now(),
        };
        const req = store.put(entry);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch {
      // ignore
    }
  }

  async deleteSectionGlosses(bookKey: string, sectionKey: string, level: number): Promise<void> {
    try {
      const hash = toStableBookHash(bookKey);
      const db = await this.openDB(hash);
      return new Promise((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const fullKey = `${CACHE_SCHEMA}::${hash}::${sectionKey}::${level}`;
        const req = store.delete(fullKey);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      });
    } catch {
      // ignore
    }
  }

  async clearBook(bookKey: string): Promise<void> {
    const hash = toStableBookHash(bookKey);
    if (this.dbs.has(hash)) {
      try {
        this.dbs.get(hash)?.close();
      } catch {}
      this.dbs.delete(hash);
    }
    return new Promise((resolve) => {
      const req = indexedDB.deleteDatabase(`${DB_NAME_PREFIX}${hash}`);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  }
}

export const wordLensDB = new WordLensDB();
