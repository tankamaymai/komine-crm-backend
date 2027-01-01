/**
 * 霊園の地図のテスト用: 地図まわりの4つのテーブルだけを持つ、メモリ上のデータベース
 */
import type { PrismaClient } from '@prisma/client';

type Row = Record<string, any>;

export interface FakeTables {
  cemeteryMap: Row[];
  cemeteryMapFrame: Row[];
  cemeteryMapFramePlot: Row[];
  physicalPlot: Row[];
}

/** structuredClone は Jest の外側の Array や Date を作り、型まで見る比較で違う物になるため自前で写す */
export function clone<T>(value: T): T {
  if (value instanceof Date) return new Date(value) as T;
  if (Array.isArray(value)) return value.map(clone) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)])) as T;
  }
  return value;
}

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (key === 'OR') return (expected as Row[]).some((item) => matches(row, item));
    const actual = row[key] ?? null;
    if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
      if ('in' in expected) return expected.in.includes(actual);
      if ('not' in expected) return actual !== expected.not;
      // つながる先の条件（例: physicalPlot: { deleted_at: null }）。行に埋め込んだ物で見る
      return actual !== null && matches(actual, expected);
    }
    return actual === expected;
  });
}

export function createFakeCemeteryDb(initial: Partial<FakeTables> = {}) {
  const db: FakeTables = {
    cemeteryMap: [],
    cemeteryMapFrame: [],
    cemeteryMapFramePlot: [],
    physicalPlot: [],
    ...clone(initial),
  };
  let nextId = 1;
  const writes: string[] = [];

  /** 結びつきから、つながる先の枠と区画をたどれるようにする（行に埋め込んであればそれを使う） */
  const related = (name: keyof FakeTables, row: Row): Row =>
    name === 'cemeteryMapFramePlot'
      ? {
          frame: db.cemeteryMapFrame.find((item) => item['id'] === row['frame_id']) ?? null,
          physicalPlot:
            db.physicalPlot.find((item) => item['id'] === row['physical_plot_id']) ?? null,
          ...row,
        }
      : row;
  const find = (name: keyof FakeTables, { where, select }: Row = {}): Row[] => {
    const follows = Boolean(select?.frame || select?.physicalPlot);
    return clone(
      db[name]
        .filter((row) => matches(related(name, row), where))
        .map((row) => (follows ? related(name, row) : row))
    );
  };

  const table = (name: keyof FakeTables, defaults: Row) => ({
    findFirst: async (args: Row = {}) => find(name, args)[0] ?? null,
    findMany: async (args: Row = {}) => find(name, args),
    create: async ({ data }: Row) => {
      const row = { id: `${name}-${nextId++}`, ...clone(defaults), ...clone(data) };
      db[name].push(row);
      writes.push(`${name}.create`);
      return clone(row);
    },
    createMany: async ({ data }: Row) => {
      for (const item of data as Row[]) {
        db[name].push({ id: `${name}-${nextId++}`, ...clone(defaults), ...clone(item) });
      }
      writes.push(`${name}.createMany`);
      return { count: data.length };
    },
    update: async ({ where, data }: Row) => {
      const row = db[name].find((item) => matches(item, where));
      if (!row) throw new Error('対象がありません');
      Object.assign(row, clone(data));
      writes.push(`${name}.update`);
      return clone(row);
    },
    updateMany: async ({ where, data }: Row) => {
      const rows = db[name].filter((row) => matches(related(name, row), where));
      rows.forEach((row) => Object.assign(row, clone(data)));
      writes.push(`${name}.updateMany`);
      return { count: rows.length };
    },
    deleteMany: async ({ where }: Row) => {
      const before = db[name].length;
      db[name] = db[name].filter((row) => !matches(related(name, row), where));
      writes.push(`${name}.deleteMany`);
      return { count: before - db[name].length };
    },
  });

  const client: Row = {
    cemeteryMap: table('cemeteryMap', {}),
    cemeteryMapFrame: table('cemeteryMapFrame', {
      source_key: null,
      label: null,
      plot_map_id: null,
      unsellable: false,
      parent_id: null,
      edited_by: null,
      updated_at: new Date(),
      deleted_at: null,
    }),
    cemeteryMapFramePlot: table('cemeteryMapFramePlot', { created_by: null }),
    physicalPlot: table('physicalPlot', { deleted_at: null }),
    $executeRaw: jest.fn(async () => 0),
  };
  client['$transaction'] = async (run: (tx: Row) => Promise<unknown>) => {
    const before = clone(db);
    try {
      return await run(client);
    } catch (error) {
      Object.assign(db, before);
      throw error;
    }
  };

  return { db, writes, prisma: client as unknown as PrismaClient };
}
