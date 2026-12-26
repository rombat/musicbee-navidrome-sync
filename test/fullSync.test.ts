import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import dayjs from 'dayjs';

import { init } from '../lib/Database.js';
import { MBNDSynchronizer } from '../lib/MBNDSynchronizer.js';

const OLD = Date.UTC(2020, 0, 1, 10);
const RECENT = Date.UTC(2026, 5, 1, 10);
// MusicBee exports local time
const CSV_DATE = '15/06/2024 12:00';
const CSV_MILLIS = dayjs('2024-06-15 12:00:00').valueOf();

const formats = [
  {
    name: 'text dates (Navidrome < 0.66.0)',
    columnType: 'datetime',
    toDb: (millis: number) => new Date(millis).toISOString().slice(0, 19).replace('T', ' ')
  },
  { name: 'integer dates (Navidrome >= 0.66.0)', columnType: 'INTEGER', toDb: (millis: number) => millis }
];

describe('fullSync on a real database', () => {
  const originalCwd = process.cwd();
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbnds-'));
    process.chdir(tmpDir); // backups are created in the working directory
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  for (const { name, columnType, toDb } of formats) {
    it(`should keep the most recent dates with ${name}`, async () => {
      const setup = init('navidrome.db');
      for (const sql of [
        'CREATE TABLE user (id TEXT, user_name TEXT, created_at TEXT)',
        'CREATE TABLE album (id TEXT, name TEXT)',
        'CREATE TABLE artist (id TEXT, name TEXT)',
        `CREATE TABLE media_file (id TEXT, path TEXT, title TEXT, album TEXT, album_id TEXT, artist_id TEXT,
          album_artist TEXT, album_artist_id TEXT)`,
        'CREATE TABLE media_file_artists (media_file_id TEXT, artist_id TEXT, role TEXT)',
        `CREATE TABLE annotation (user_id TEXT, item_id TEXT, item_type TEXT, play_count INTEGER DEFAULT 0,
          rating INTEGER DEFAULT 0, starred BOOL DEFAULT FALSE, play_date ${columnType}, starred_at ${columnType},
          UNIQUE (user_id, item_id, item_type))`,
        "INSERT INTO user VALUES ('u1', 'me', '2024-01-01 00:00:00')",
        "INSERT INTO album VALUES ('al1', 'Album')",
        "INSERT INTO artist VALUES ('ar1', 'Artist')"
      ]) {
        setup.prepare(sql).run();
      }
      for (const id of ['t1', 't2', 't3']) {
        setup
          .prepare("INSERT INTO media_file VALUES (?, ?, ?, 'Album', 'al1', 'ar1', 'Artist', 'ar1')")
          .run(id, `Artist/Album/${id}.mp3`, id);
        setup.prepare("INSERT INTO media_file_artists VALUES (?, 'ar1', 'artist')").run(id);
      }
      const insertAnnotation = setup.prepare(
        "INSERT INTO annotation (user_id, item_id, item_type, play_count, play_date) VALUES ('u1', ?, ?, 1, ?)"
      );
      insertAnnotation.run('t1', 'media_file', toDb(OLD));
      insertAnnotation.run('t2', 'media_file', toDb(RECENT));
      insertAnnotation.run('al1', 'album', toDb(OLD));
      setup.close();

      const csvRow = (id: string, love: string) => `Artist\\Album;${id}.mp3;Album;${id};${CSV_DATE};5;80;${love};0`;
      fs.writeFileSync(
        'export.csv',
        [
          '<File path>;<Filename>;<Folder>;<Title>;<Last Played>;<Play Count>;<Rating>;<Love>;<Skip Count>',
          csvRow('t1', ''),
          csvRow('t2', ''),
          csvRow('t3', 'L')
        ].join('\n')
      );

      await new MBNDSynchronizer({
        csv: 'export.csv',
        db: 'navidrome.db',
        datetimeFormat: 'DD/MM/YYYY HH:mm',
        verbose: true
      }).run('fullSync');

      const result = init('navidrome.db');
      const rows = result.query<{ item_id: string; play_date: unknown; starred_at: unknown }>(
        'SELECT item_id, play_date, starred_at FROM annotation'
      );
      result.close();

      assert.deepStrictEqual(Object.fromEntries(rows.map(r => [r.item_id, [r.play_date, r.starred_at]])), {
        t1: [toDb(CSV_MILLIS), null],
        t2: [toDb(RECENT), null],
        t3: [toDb(CSV_MILLIS), toDb(CSV_MILLIS)],
        al1: [toDb(RECENT), null],
        ar1: [toDb(RECENT), null]
      });
    });
  }
});
