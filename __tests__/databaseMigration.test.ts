import { open, type DB } from '@op-engineering/op-sqlite';

import { initializeDatabase } from '../src/shared/lib/db';
import { DATABASE_SCHEMA_VERSION } from '../src/shared/lib/db/schema';

function readUserVersion(db: DB): number {
  const row = db.executeSync('SELECT user_version FROM pragma_user_version')
    .rows[0];
  return Number(row?.user_version);
}

function columnNames(db: DB, table: string): string[] {
  return db
    .executeSync(`SELECT name FROM pragma_table_info('${table}')`)
    .rows.map(row => String(row.name));
}

/**
 * The Node sqlite adapter returns no rows for `PRAGMA user_version`.
 * Rewrite that read so schema detection matches the device.
 */
function stubPragmaUserVersionRead(db: DB) {
  const executeSync = db.executeSync.bind(db);
  return jest
    .spyOn(db, 'executeSync')
    .mockImplementation((query, params) =>
      executeSync(
        query === 'PRAGMA user_version'
          ? 'SELECT user_version FROM pragma_user_version'
          : query,
        params,
      ),
    );
}

it('rolls back a failed schema upgrade and applies it on the next launch', async () => {
  const db = open({ name: 'migration-rollback.sqlite', location: ':memory:' });
  const pragmaSpy = stubPragmaUserVersionRead(db);

  try {
    await initializeDatabase(db);
    await db.execute('ALTER TABLE calendar_days DROP COLUMN holiday_name_es');
    await db.execute('PRAGMA user_version = 4');

    const execute = db.execute.bind(db);
    const failingExecute = jest
      .spyOn(db, 'execute')
      .mockImplementation(async (query, params) => {
        const result = await execute(query, params);
        if (
          typeof query === 'string' &&
          query.includes('ADD COLUMN holiday_name_es')
        ) {
          throw new Error('migration interrupted');
        }
        return result;
      });

    await expect(initializeDatabase(db)).rejects.toThrow(
      'migration interrupted',
    );
    expect(readUserVersion(db)).toBe(4);
    expect(columnNames(db, 'calendar_days')).not.toContain('holiday_name_es');

    failingExecute.mockRestore();

    await initializeDatabase(db);

    expect(readUserVersion(db)).toBe(DATABASE_SCHEMA_VERSION);
    expect(columnNames(db, 'calendar_days')).toContain('holiday_name_es');
  } finally {
    pragmaSpy.mockRestore();
    db.close();
  }
});
