import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { SQLitePersistenceProvider, applyPerformancePragmas } from './sqlite-provider.js';

// ─── Test Factories ──────────────────────────────────────────────────

function createProvider(path = ':memory:'): SQLitePersistenceProvider {
  return new SQLitePersistenceProvider(path);
}

function createProviderWithTable(
  tableDDL = 'CREATE TABLE t (id TEXT PRIMARY KEY, val TEXT)',
): SQLitePersistenceProvider {
  const provider = createProvider();
  provider.execSql(tableDDL);
  return provider;
}

function createProviderWithFts(opts?: {
  table?: string;
  columns?: string[];
  rows?: Array<Record<string, unknown>>;
}): SQLitePersistenceProvider {
  const table = opts?.table ?? 'docs';
  const columns = opts?.columns ?? ['title', 'body'];
  const colDefs = columns.map((c) => `${c} TEXT`).join(', ');
  const colNames = columns.join(', ');
  const ftsTable = `${table}_fts`;

  const provider = createProvider();
  provider.execSql(
    `CREATE TABLE ${table} (rowid INTEGER PRIMARY KEY, ${colDefs});` +
      `CREATE VIRTUAL TABLE ${ftsTable} USING fts5(${colNames}, content=${table}, content_rowid=rowid);`,
  );

  if (opts?.rows) {
    for (let i = 0; i < opts.rows.length; i++) {
      const row = opts.rows[i];
      const vals = columns.map((c) => row[c] as string);
      const placeholders = columns.map(() => '?').join(', ');
      const rowid = i + 1;
      provider.run(
        `INSERT INTO ${table} (rowid, ${colNames}) VALUES (?, ${placeholders})`,
        [rowid, ...vals],
      );
      provider.run(
        `INSERT INTO ${ftsTable} (rowid, ${colNames}) VALUES (?, ${placeholders})`,
        [rowid, ...vals],
      );
    }
  }

  return provider;
}

function tmpDbPath(): string {
  const dir = join(tmpdir(), 'soleri-test-' + randomUUID());
  return join(dir, 'test.db');
}

// ─── Cleanup ─────────────────────────────────────────────────────────

const providers: SQLitePersistenceProvider[] = [];

function tracked(p: SQLitePersistenceProvider): SQLitePersistenceProvider {
  providers.push(p);
  return p;
}

afterEach(() => {
  for (const p of providers) {
    try {
      p.close();
    } catch {
      // already closed
    }
  }
  providers.length = 0;
});

// ─── applyPerformancePragmas ─────────────────────────────────────────

describe('applyPerformancePragmas', () => {
  it('sets cache_size to 64MB', () => {
    // Arrange
    const dbPath = tmpDbPath();
    mkdirSync(join(dbPath, '..'), { recursive: true });
    const p = tracked(createProvider(dbPath));
    const db = p.getDatabase();

    // Act
    applyPerformancePragmas(db);

    // Assert
    const result = db.pragma('cache_size') as Array<{ cache_size: number }>;
    expect(result[0].cache_size).toBe(-64000);

    // Cleanup
    rmSync(join(dbPath, '..'), { recursive: true, force: true });
  });

  it('sets temp_store to MEMORY (2)', () => {
    // Arrange
    const dbPath = tmpDbPath();
    mkdirSync(join(dbPath, '..'), { recursive: true });
    const p = tracked(createProvider(dbPath));
    const db = p.getDatabase();

    // Act
    applyPerformancePragmas(db);

    // Assert
    const result = db.pragma('temp_store') as Array<{ temp_store: number }>;
    expect(result[0].temp_store).toBe(2);

    // Cleanup
    rmSync(join(dbPath, '..'), { recursive: true, force: true });
  });

  it('sets mmap_size to 256MB', () => {
    // Arrange
    const dbPath = tmpDbPath();
    mkdirSync(join(dbPath, '..'), { recursive: true });
    const p = tracked(createProvider(dbPath));
    const db = p.getDatabase();

    // Act
    applyPerformancePragmas(db);

    // Assert
    const result = db.pragma('mmap_size') as Array<{ mmap_size: number }>;
    expect(result[0].mmap_size).toBe(268435456);

    // Cleanup
    rmSync(join(dbPath, '..'), { recursive: true, force: true });
  });
});

// ─── SQLitePersistenceProvider ────────────────────────────────────────

describe('SQLitePersistenceProvider', () => {
  describe('execSql', () => {
    it('creates tables and allows insert/select', () => {
      // Arrange
      const p = tracked(createProvider());
      p.execSql('CREATE TABLE test (id TEXT PRIMARY KEY, val TEXT)');

      // Act
      p.run('INSERT INTO test (id, val) VALUES (?, ?)', ['a', 'hello']);
      const row = p.get<{ id: string; val: string }>('SELECT * FROM test WHERE id = ?', ['a']);

      // Assert
      expect(row).toEqual({ id: 'a', val: 'hello' });
    });
  });

  describe('run', () => {
    it('inserts with named params and returns changes=1', () => {
      // Arrange
      const p = tracked(createProviderWithTable('CREATE TABLE t (id TEXT PRIMARY KEY, name TEXT)'));

      // Act
      const result = p.run('INSERT INTO t (id, name) VALUES (@id, @name)', {
        id: '1',
        name: 'test',
      });

      // Assert
      expect(result.changes).toBe(1);
    });

    it('inserts with positional params and returns changes=1', () => {
      // Arrange
      const p = tracked(createProviderWithTable('CREATE TABLE t (id TEXT PRIMARY KEY)'));

      // Act
      const result = p.run('INSERT INTO t (id) VALUES (?)', ['x']);

      // Assert
      expect(result.changes).toBe(1);
    });

    it('inserts with no params and returns correct lastInsertRowid', () => {
      // Arrange
      const p = tracked(
        createProviderWithTable('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT)'),
      );

      // Act
      const result = p.run('INSERT INTO t DEFAULT VALUES');

      // Assert
      expect(result.changes).toBe(1);
      expect(result.lastInsertRowid).toBe(1);
    });
  });

  describe('get', () => {
    it('returns undefined when no row matches', () => {
      // Arrange
      const p = tracked(createProviderWithTable());

      // Act
      const row = p.get('SELECT * FROM t WHERE id = ?', ['nonexistent']);

      // Assert
      expect(row).toBeUndefined();
    });

    it('returns the matching row with correct shape', () => {
      // Arrange
      const p = tracked(createProviderWithTable());
      p.run('INSERT INTO t (id, val) VALUES (?, ?)', ['k1', 'v1']);

      // Act
      const row = p.get<{ id: string; val: string }>('SELECT * FROM t WHERE id = ?', ['k1']);

      // Assert
      expect(row).toEqual({ id: 'k1', val: 'v1' });
    });
  });

  describe('all', () => {
    it('returns empty array when no rows exist', () => {
      // Arrange
      const p = tracked(createProviderWithTable());

      // Act
      const rows = p.all('SELECT * FROM t');

      // Assert
      expect(rows).toEqual([]);
    });

    it('returns all rows in correct order', () => {
      // Arrange
      const p = tracked(createProviderWithTable('CREATE TABLE t (id TEXT PRIMARY KEY, val INTEGER)'));
      p.run('INSERT INTO t VALUES (?, ?)', ['a', 1]);
      p.run('INSERT INTO t VALUES (?, ?)', ['b', 2]);
      p.run('INSERT INTO t VALUES (?, ?)', ['c', 3]);

      // Act
      const rows = p.all<{ id: string; val: number }>('SELECT * FROM t ORDER BY id');

      // Assert
      expect(rows).toHaveLength(3);
      expect(rows[0]).toEqual({ id: 'a', val: 1 });
      expect(rows[1]).toEqual({ id: 'b', val: 2 });
      expect(rows[2]).toEqual({ id: 'c', val: 3 });
    });
  });

  describe('transaction', () => {
    it('commits all statements on success', () => {
      // Arrange
      const p = tracked(createProviderWithTable());

      // Act
      p.transaction(() => {
        p.run('INSERT INTO t VALUES (?, ?)', ['a', '1']);
        p.run('INSERT INTO t VALUES (?, ?)', ['b', '2']);
      });

      // Assert
      const rows = p.all('SELECT * FROM t');
      expect(rows).toHaveLength(2);
    });

    it('rolls back all statements on error', () => {
      // Arrange
      const p = tracked(createProviderWithTable());

      // Act & Assert
      expect(() =>
        p.transaction(() => {
          p.run('INSERT INTO t VALUES (?, ?)', ['a', '1']);
          throw new Error('rollback');
        }),
      ).toThrow('rollback');

      const rows = p.all('SELECT * FROM t');
      expect(rows).toHaveLength(0);
    });

    it('returns the value from the transaction function', () => {
      // Arrange
      const p = tracked(createProviderWithTable());

      // Act
      const result = p.transaction(() => {
        p.run('INSERT INTO t VALUES (?, ?)', ['a', '1']);
        return 42;
      });

      // Assert
      expect(result).toBe(42);
    });
  });

  describe('getDatabase', () => {
    it('returns a database object with prepare method', () => {
      // Arrange
      const p = tracked(createProvider());

      // Act
      const db = p.getDatabase();

      // Assert
      expect(db).toHaveProperty('prepare');
      expect(typeof db.prepare).toBe('function');
    });
  });

  describe('close', () => {
    it('prevents further operations after closing', () => {
      // Arrange
      const p = createProvider();

      // Act
      p.close();

      // Assert
      expect(() => p.run('SELECT 1')).toThrow();
    });
  });

  describe('backend', () => {
    it('returns "sqlite"', () => {
      // Arrange
      const p = tracked(createProvider());

      // Act & Assert
      expect(p.backend).toBe('sqlite');
    });
  });

  describe('ftsSearch', () => {
    it('returns matching rows by FTS query', () => {
      // Arrange
      const p = tracked(
        createProviderWithFts({
          rows: [
            { title: 'Hello World', body: 'This is a test document' },
            { title: 'Goodbye', body: 'Another test here' },
          ],
        }),
      );

      // Act
      const results = p.ftsSearch<{ title: string; body: string }>('docs', 'hello');

      // Assert
      expect(results).toHaveLength(1);
      expect(results[0].title).toBe('Hello World');
    });

    it('respects limit option', () => {
      // Arrange
      const p = tracked(
        createProviderWithFts({
          table: 'items',
          columns: ['name'],
          rows: [{ name: 'test alpha' }, { name: 'test beta' }, { name: 'test gamma' }],
        }),
      );

      // Act
      const limited = p.ftsSearch<{ name: string }>('items', 'test', { limit: 2 });

      // Assert
      expect(limited).toHaveLength(2);
    });

    it('respects offset option', () => {
      // Arrange
      const p = tracked(
        createProviderWithFts({
          table: 'items',
          columns: ['name'],
          rows: [{ name: 'test alpha' }, { name: 'test beta' }, { name: 'test gamma' }],
        }),
      );

      // Act
      const offset = p.ftsSearch<{ name: string }>('items', 'test', { limit: 1, offset: 2 });

      // Assert
      expect(offset).toHaveLength(1);
    });

    it('applies filters on joined base table', () => {
      // Arrange
      const p = tracked(createProvider());
      p.execSql(`
        CREATE TABLE notes (rowid INTEGER PRIMARY KEY, title TEXT, category TEXT);
        CREATE VIRTUAL TABLE notes_fts USING fts5(title, content=notes, content_rowid=rowid);
        INSERT INTO notes (rowid, title, category) VALUES (1, 'design pattern', 'arch');
        INSERT INTO notes (rowid, title, category) VALUES (2, 'design review', 'process');
        INSERT INTO notes_fts (rowid, title) VALUES (1, 'design pattern');
        INSERT INTO notes_fts (rowid, title) VALUES (2, 'design review');
      `);

      // Act
      const filtered = p.ftsSearch<{ title: string; category: string }>('notes', 'design', {
        filters: { category: 'arch' },
      });

      // Assert
      expect(filtered).toHaveLength(1);
      expect(filtered[0].category).toBe('arch');
    });
  });

  describe('ftsRebuild', () => {
    it('does not throw when FTS table does not exist', () => {
      // Arrange
      const p = tracked(createProvider());

      // Act & Assert
      expect(() => p.ftsRebuild('nonexistent')).not.toThrow();
    });
  });

  // ─── Edge Cases ──────────────────────────────────────────────────────

  describe('edge cases', () => {
    describe('WAL mode verification', () => {
      it('supports WAL journal mode when explicitly set', () => {
        // Arrange
        const dbPath = tmpDbPath();
        const p = tracked(createProvider(dbPath));

        // Act
        p.run('PRAGMA journal_mode = WAL');
        const result = p.get<{ journal_mode: string }>('PRAGMA journal_mode');

        // Assert
        expect(result?.journal_mode).toBe('wal');

        // Cleanup
        rmSync(join(dbPath, '..'), { recursive: true, force: true });
      });

      it('defaults to non-WAL mode for in-memory databases', () => {
        // Arrange
        const p = tracked(createProvider());

        // Act
        const result = p.get<{ journal_mode: string }>('PRAGMA journal_mode');

        // Assert
        expect(result?.journal_mode).toBe('memory');
      });
    });

    describe('corrupt DB recovery', () => {
      it('throws on opening a file with corrupt data', () => {
        // Arrange
        const dbPath = tmpDbPath();
        mkdirSync(join(dbPath, '..'), { recursive: true });
        writeFileSync(dbPath, 'this is not a valid sqlite file');

        // Act & Assert
        expect(() => {
          const p = new SQLitePersistenceProvider(dbPath);
          // Force DB interaction to trigger corruption detection
          p.execSql('CREATE TABLE t (id TEXT)');
        }).toThrow();

        // Cleanup
        rmSync(join(dbPath, '..'), { recursive: true, force: true });
      });

      it('recovers gracefully when a fresh DB replaces a corrupt one', () => {
        // Arrange
        const dbPath = tmpDbPath();
        mkdirSync(join(dbPath, '..'), { recursive: true });
        writeFileSync(dbPath, 'corrupt data');

        // Act — remove corrupt file and create fresh
        rmSync(dbPath);
        const p = tracked(createProvider(dbPath));
        p.execSql('CREATE TABLE t (id TEXT PRIMARY KEY)');
        p.run('INSERT INTO t VALUES (?)', ['recovered']);
        const row = p.get<{ id: string }>('SELECT * FROM t WHERE id = ?', ['recovered']);

        // Assert
        expect(row).toEqual({ id: 'recovered' });

        // Cleanup
        rmSync(join(dbPath, '..'), { recursive: true, force: true });
      });
    });

    describe('concurrent access', () => {
      it('handles multiple providers reading the same file-backed DB', () => {
        // Arrange
        const dbPath = tmpDbPath();
        const writer = tracked(createProvider(dbPath));
        writer.run('PRAGMA journal_mode = WAL');
        writer.execSql('CREATE TABLE t (id TEXT PRIMARY KEY, val TEXT)');
        writer.run('INSERT INTO t VALUES (?, ?)', ['k1', 'v1']);

        // Act — open a second reader
        const reader = tracked(createProvider(dbPath));
        const row = reader.get<{ id: string; val: string }>('SELECT * FROM t WHERE id = ?', [
          'k1',
        ]);

        // Assert
        expect(row).toEqual({ id: 'k1', val: 'v1' });

        // Cleanup
        writer.close();
        reader.close();
        rmSync(join(dbPath, '..'), { recursive: true, force: true });
      });

      it('handles rapid sequential writes without errors', () => {
        // Arrange
        const p = tracked(
          createProviderWithTable('CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT)'),
        );

        // Act
        for (let i = 0; i < 100; i++) {
          p.run('INSERT INTO t VALUES (?, ?)', [i, `val-${i}`]);
        }
        const count = p.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM t');

        // Assert
        expect(count?.cnt).toBe(100);
      });
    });

    describe('file-backed database', () => {
      it('creates parent directory if it does not exist', () => {
        // Arrange
        const dbPath = tmpDbPath();

        // Act
        const p = tracked(createProvider(dbPath));
        p.execSql('CREATE TABLE t (id TEXT PRIMARY KEY)');

        // Assert
        expect(existsSync(dbPath)).toBe(true);

        // Cleanup
        p.close();
        rmSync(join(dbPath, '..'), { recursive: true, force: true });
      });

      it('applies performance pragmas for file-backed databases', () => {
        // Arrange
        const dbPath = tmpDbPath();

        // Act
        const p = tracked(createProvider(dbPath));
        const db = p.getDatabase();

        // Assert — verify pragmas were applied in constructor
        const cacheSize = db.pragma('cache_size') as Array<{ cache_size: number }>;
        expect(cacheSize[0].cache_size).toBe(-64000);

        // Cleanup
        p.close();
        rmSync(join(dbPath, '..'), { recursive: true, force: true });
      });

      it('does not apply performance pragmas for in-memory databases', () => {
        // Arrange & Act
        const p = tracked(createProvider());
        const db = p.getDatabase();

        // Assert — default cache_size should NOT be -64000
        const cacheSize = db.pragma('cache_size') as Array<{ cache_size: number }>;
        expect(cacheSize[0].cache_size).not.toBe(-64000);
      });
    });
  });
});
