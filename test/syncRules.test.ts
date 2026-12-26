process.env.TZ = 'Europe/Paris'; // a timezone with daylight saving time

import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { init } from '../lib/Database.js';
import { MBNDSynchronizer, type RawSyncOptions } from '../lib/MBNDSynchronizer.js';

type CsvTrack = {
  id: string;
  title?: string;
  folder?: string;
  lastPlayed?: string;
  playCount?: number;
  rating?: number;
  love?: string;
};

describe('sync rules on a real database', () => {
  const originalCwd = process.cwd();
  let tmpDir: string;

  const execute = (...statements: string[]) => {
    const database = init('navidrome.db');
    for (const sql of statements) {
      database.prepare(sql).run();
    }
    database.close();
  };

  const select = (sql: string) => {
    const database = init('navidrome.db');
    const rows = database.query(sql).map(row => ({ ...row }));
    database.close();
    return rows;
  };

  const addTrack = (
    id: string,
    {
      file = id,
      title = file,
      folder = 'Artist/Album',
      missing = 0
    }: { file?: string; title?: string; folder?: string; missing?: number } = {}
  ) =>
    execute(
      `INSERT INTO media_file VALUES ('${id}', '${folder}/${file}.mp3', '${title}', 'Album', 'al1', 'ar1', 'Artist', 'ar1', ${missing}, 0)`,
      `INSERT INTO media_file_artists VALUES ('${id}', 'ar1', 'artist')`
    );

  const writeCsv = (tracks: CsvTrack[], extraLines: string[] = []) => {
    const rows = tracks.map(
      ({ id, title = id, folder = 'Artist\\Album', lastPlayed = 'Unknown', playCount = 0, rating = 0, love = '' }) =>
        `M:\\${folder};${id}.mp3;Album;${title};${lastPlayed};${playCount};${rating};${love};0`
    );
    fs.writeFileSync(
      'export.csv',
      [
        '<File path>;<Filename>;<Folder>;<Title>;<Last Played>;<Play Count>;<Rating>;<Love>;<Skip Count>',
        ...rows,
        ...extraLines
      ].join('\n')
    );
  };

  const syncExport = (options: RawSyncOptions = {}) =>
    new MBNDSynchronizer({
      csv: 'export.csv',
      db: 'navidrome.db',
      datetimeFormat: 'DD/MM/YYYY HH:mm',
      verbose: true,
      ...options
    }).run('fullSync');

  const fullSync = async (tracks: CsvTrack[], options: RawSyncOptions = {}, extraLines: string[] = []) => {
    writeCsv(tracks, extraLines);
    await syncExport(options);
  };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbnds-'));
    process.chdir(tmpDir); // backups are created in the working directory
    execute(
      'CREATE TABLE user (id TEXT, user_name TEXT, created_at INTEGER)',
      'CREATE TABLE album (id TEXT, name TEXT, average_rating REAL NOT NULL DEFAULT 0)',
      'CREATE TABLE artist (id TEXT, name TEXT, average_rating REAL NOT NULL DEFAULT 0)',
      `CREATE TABLE media_file (id TEXT, path TEXT, title TEXT, album TEXT, album_id TEXT, artist_id TEXT, album_artist TEXT,
        album_artist_id TEXT, missing BOOLEAN DEFAULT FALSE NOT NULL, average_rating REAL NOT NULL DEFAULT 0)`,
      'CREATE TABLE media_file_artists (media_file_id TEXT, artist_id TEXT, role TEXT)',
      `CREATE TABLE annotation (user_id TEXT, item_id TEXT, item_type TEXT, play_count INTEGER DEFAULT 0, rating INTEGER DEFAULT 0,
        starred BOOL DEFAULT FALSE NOT NULL, play_date INTEGER, starred_at INTEGER, rated_at INTEGER, UNIQUE (user_id, item_id, item_type))`,
      "INSERT INTO user VALUES ('newest', 'other', 2000), ('oldest', 'me', 1000)",
      "INSERT INTO album VALUES ('al1', 'Album', 0)",
      "INSERT INTO artist VALUES ('ar1', 'Artist', 0)"
    );
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('database file safety', () => {
    const dbFiles = () => fs.readdirSync('.').filter(file => file.startsWith('navidrome.db'));

    for (const suffix of ['-wal', '-journal']) {
      it(`should refuse to start when a ${suffix} file holds changes`, async () => {
        addTrack('t1');
        const original = fs.readFileSync('navidrome.db');
        fs.writeFileSync(`navidrome.db${suffix}`, 'changes');

        await assert.rejects(fullSync([{ id: 't1', playCount: 1 }]), /holds changes missing from the DB file/);

        assert.ok(fs.readFileSync('navidrome.db').equals(original));
        assert.strictEqual(fs.readFileSync(`navidrome.db${suffix}`, 'utf8'), 'changes');
      });
    }

    it('should leave the file as it was when the sync fails after writing tracks and albums', async () => {
      addTrack('t1');
      execute('DROP TABLE media_file_artists', 'DROP TABLE artist');
      const original = fs.readFileSync('navidrome.db');

      await assert.rejects(fullSync([{ id: 't1', playCount: 1 }]), /no such table: artist/);

      assert.ok(fs.readFileSync('navidrome.db').equals(original));
      assert.deepStrictEqual(dbFiles(), ['navidrome.db']);
    });

    const interruptedSync = (moment: string) => {
      const script = path.join(import.meta.dirname, 'fixtures/interruptedSync.ts');
      return spawnSync(process.execPath, [...process.execArgv, script, moment], { encoding: 'utf8', timeout: 30_000 });
    };

    it('should not add play counts twice when a killed --first sync is run again', async () => {
      addTrack('t1');
      execute("INSERT INTO annotation (user_id, item_id, item_type, play_count) VALUES ('oldest', 't1', 'media_file', 5)");
      const tracks = [{ id: 't1', playCount: 3 }];
      writeCsv(tracks);

      interruptedSync('killed after writing the tracks');
      await assert.rejects(fullSync(tracks, { first: true }), /holds changes missing from the DB file/);

      // As told by the error: start again from the backup
      fs.rmSync('navidrome.db-journal');
      fs.copyFileSync(path.join('backups', fs.readdirSync('backups')[0]), 'navidrome.db');
      await fullSync(tracks, { first: true });
      assert.strictEqual(select("SELECT play_count FROM annotation WHERE item_id = 't1'")[0].play_count, 8);
    });

    for (const moment of ['after writing the tracks', 'just after the end']) {
      it(`should restore the backup and say so when interrupted ${moment}`, () => {
        addTrack('t1');
        writeCsv([{ id: 't1', playCount: 1 }]);
        const original = fs.readFileSync('navidrome.db');

        const { status, stdout, stderr } = interruptedSync(moment);

        assert.strictEqual(status, 1, stderr);
        assert.strictEqual(stdout.match(/DB has been restored from \S+_backup\.db: nothing has been synced/g)?.length, 1, stdout);
        assert.ok(fs.readFileSync('navidrome.db').equals(original));
      });
    }

    it('should accept an empty -wal file', async () => {
      addTrack('t1');
      fs.writeFileSync('navidrome.db-wal', '');
      await fullSync([{ id: 't1', playCount: 1 }]);
      assert.strictEqual(select("SELECT play_count FROM annotation WHERE item_id = 't1'")[0].play_count, 1);
    });
  });

  for (const table of ['user', 'album']) {
    it(`should refuse to sync a database whose ${table} table is corrupt`, async () => {
      addTrack('t1');
      const [{ rootpage }] = select(`SELECT rootpage FROM sqlite_master WHERE name = '${table}'`);
      const damaged = fs.readFileSync('navidrome.db');
      damaged.fill(0xff, (Number(rootpage) - 1) * 4096, Number(rootpage) * 4096);
      fs.writeFileSync('navidrome.db', damaged);

      await assert.rejects(fullSync([{ id: 't1', playCount: 1 }]), /database is corrupt/);

      assert.ok(fs.readFileSync('navidrome.db').equals(damaged), 'the file should be left as it was');
    });
  }

  describe('values breaking the rule of their column', () => {
    beforeEach(() => {
      addTrack('t1');
      // As some Navidrome migrations do: the column becomes NOT NULL whatever its values
      execute(
        'ALTER TABLE artist ADD COLUMN created_at INTEGER',
        'PRAGMA writable_schema = ON',
        "UPDATE sqlite_master SET sql = replace(sql, 'created_at INTEGER', 'created_at INTEGER NOT NULL') WHERE name = 'artist'"
      );
      assert.deepStrictEqual(select('PRAGMA quick_check'), [{ quick_check: 'NULL value in artist.created_at' }]);
    });

    it('should not prevent a sync', async () => {
      await fullSync([{ id: 't1', playCount: 1 }]);
      assert.strictEqual(select("SELECT play_count FROM annotation WHERE item_id = 't1'")[0].play_count, 1);
    });

    it('should not hide a corrupt table', async () => {
      execute('CREATE VIRTUAL TABLE search USING fts5(title)', "INSERT INTO search VALUES ('t1')", 'DELETE FROM search_data');
      await assert.rejects(fullSync([{ id: 't1', playCount: 1 }]), /database is corrupt/);
    });
  });

  it('should use the oldest user by default', async () => {
    addTrack('t1');
    await fullSync([{ id: 't1', playCount: 1 }]);
    assert.deepStrictEqual(select('SELECT DISTINCT user_id FROM annotation'), [{ user_id: 'oldest' }]);
  });

  it('should update annotations whose play count and rating are null', async () => {
    addTrack('t1');
    for (const [id, type] of [
      ['t1', 'media_file'],
      ['al1', 'album'],
      ['ar1', 'artist']
    ]) {
      execute(
        `INSERT INTO annotation (user_id, item_id, item_type, play_count, rating) VALUES ('oldest', '${id}', '${type}', NULL, NULL)`
      );
    }

    await fullSync([{ id: 't1', playCount: 3 }]);

    assert.deepStrictEqual(select('SELECT item_id, play_count FROM annotation ORDER BY item_id'), [
      { item_id: 'al1', play_count: 3 },
      { item_id: 'ar1', play_count: 3 },
      { item_id: 't1', play_count: 3 }
    ]);
  });

  describe('tracks with the same title, file name and parent folders', () => {
    const trackOf = (artist: string, playCount: number, root = '') => ({
      id: 'Intro',
      folder: `${root}${artist}\\Live\\CD1`,
      playCount
    });
    const plays = () =>
      Object.fromEntries(
        select("SELECT item_id, play_count FROM annotation WHERE item_type = 'media_file'").map(row => [
          row.item_id,
          row.play_count
        ])
      );

    it('should not give the plays of a track absent from Navidrome to the other one', async () => {
      addTrack('B', { file: 'Intro', folder: 'B/Live/CD1' });
      await fullSync([trackOf('A', 50), trackOf('B', 3)]);
      assert.deepStrictEqual(plays(), { B: 3 });
    });

    it('should not either when the other one was never played, whatever their order', async () => {
      addTrack('B', { file: 'Intro', folder: 'B/Live/CD1' });
      await fullSync([trackOf('B', 0), trackOf('A', 50)]);
      assert.deepStrictEqual(plays(), {});
    });

    it('should not either when the libraries have different roots', async () => {
      addTrack('B', { file: 'Intro', folder: '/srv/music/B/Live/CD1' });
      await fullSync([trackOf('A', 50, 'data\\'), trackOf('B', 3, 'data\\')]);
      assert.deepStrictEqual(plays(), { B: 3 });
    });

    for (const others of [[], [trackOf('Other', 3)]]) {
      it(`should prefer the closest file whatever its case, ${others.length ? 'with' : 'without'} the other one in MusicBee`, async () => {
        addTrack('Other', { file: 'Intro', folder: 'Other/Live/CD1' });
        addTrack('Abba', { file: 'Intro', folder: 'Abba/Live/CD1' });
        await fullSync([trackOf('ABBA', 50), ...others]);
        assert.deepStrictEqual(plays(), others.length ? { Abba: 50, Other: 3 } : { Abba: 50 });
      });
    }

    it('should update both when both are in Navidrome', async () => {
      addTrack('A', { file: 'Intro', folder: 'A/Live/CD1' });
      addTrack('B', { file: 'Intro', folder: 'B/Live/CD1' });
      await fullSync([trackOf('A', 50), trackOf('B', 3)]);
      assert.deepStrictEqual(plays(), { A: 50, B: 3 });
    });
  });

  describe('the same track twice in MusicBee', () => {
    const copyIn = (root: string, playCount: number, rating = 0) => ({
      id: 't1',
      folder: `${root}\\Artist\\Album`,
      playCount,
      rating
    });
    const annotation = () => select("SELECT play_count, rating FROM annotation WHERE item_id = 't1'")[0];

    for (const plays of [
      [10, 10],
      [10, 8],
      [8, 10]
    ]) {
      for (const { first, expected } of [
        { first: true, expected: 15 },
        { first: false, expected: 10 }
      ]) {
        it(`should only use the most played one, with ${plays.join(' and ')} plays${first ? ' and --first' : ''}`, async () => {
          addTrack('t1');
          execute("INSERT INTO annotation (user_id, item_id, item_type, play_count) VALUES ('oldest', 't1', 'media_file', 5)");
          await fullSync([copyIn('Old', plays[0]), copyIn('New', plays[1])], { first });
          assert.strictEqual(annotation().play_count, expected);
        });
      }
    }

    it('should use one even if none was played', async () => {
      addTrack('t1');
      await fullSync([copyIn('Old', 0), copyIn('New', 0, 80)], { first: true });
      assert.strictEqual(annotation().rating, 4);
    });

    it('should tell which one was not used', async () => {
      addTrack('t1');
      const { mock: error } = mock.method(console, 'error', () => {});
      const { mock: warn } = mock.method(console, 'warn', () => {});
      try {
        await fullSync([copyIn('Old', 8), copyIn('New', 10), { id: 'absent', playCount: 1 }], { exportNotFound: true });
        assert.deepStrictEqual(
          error.calls.map(call => call.arguments[0]),
          [
            'track not found. path: M:\\Old\\Artist\\Album | filename: t1.mp3 | its Navidrome file is used by another MusicBee track',
            'track not found. path: M:\\Artist\\Album | filename: absent.mp3'
          ]
        );
        assert.deepStrictEqual(
          warn.calls.map(call => call.arguments[0]),
          ['2 tracks not found']
        );
        const exported = fs.readdirSync('.').find(file => file.startsWith('not_found_tracks')) as string;
        assert.match(fs.readFileSync(exported, 'utf8'), /M:\\Old\\Artist\\Album\\t1\.mp3/);
      } finally {
        mock.restoreAll();
      }
    });
  });

  describe('file names and folders in another case', () => {
    const cases = [
      { name: 'an accented letter', files: ['Artist/Album/École'], track: 'école', expected: 'Artist/Album/École' },
      {
        name: 'several accented letters',
        files: ['Artist/Album/ÉTÉ À PARIS'],
        track: 'été à paris',
        expected: 'Artist/Album/ÉTÉ À PARIS'
      },
      { name: 'a ligature', files: ['Artist/Album/Œuvre'], track: 'œuvre', expected: 'Artist/Album/Œuvre' },
      { name: 'another alphabet', files: ['Artist/Album/Привет'], track: 'привет', expected: 'Artist/Album/Привет' },
      {
        name: 'an accented folder',
        files: ['Artist/ÉTÉ/Song'],
        track: 'song',
        folder: 'Artist\\été',
        expected: 'Artist/ÉTÉ/Song'
      },
      {
        name: 'an accent stored as a separate character',
        files: ['Artist/Album/École'.normalize('NFD')],
        track: 'École'.normalize('NFC'),
        expected: 'Artist/Album/École'.normalize('NFD')
      },
      { name: 'both cases', files: ['Artist/Album/École', 'Artist/Album/école'], track: 'école', expected: 'Artist/Album/école' },
      {
        name: 'SQL wildcards',
        files: ['Artist/Album/100 a live', 'Artist/Album/100%_live'],
        track: '100%_live',
        expected: 'Artist/Album/100%_live'
      },
      { name: 'a missing accent', files: ['Artist/Album/École'], track: 'Ecole' },
      { name: 'a longer file name', files: ['Artist/Album/02 - École'], track: 'École' },
      { name: 'another folder', files: ['Artist/Other/École'], track: 'école' },
      { name: 'another title', files: ['Artist/Album/École'], track: 'école', title: 'Another title' }
    ];

    for (const { name, files, track, title = 'Title', folder, expected } of cases) {
      it(`should ${expected ? 'match' : 'not match'} with ${name}`, async () => {
        for (const file of files) {
          const [, artistFolder, fileName] = file.match(/^(.*)\/(.*)$/) as string[];
          addTrack(file, { file: fileName, title: 'Title', folder: artistFolder });
        }
        await fullSync([{ id: track, title, folder, playCount: 1 }]);
        assert.deepStrictEqual(
          select("SELECT item_id FROM annotation WHERE item_type = 'media_file'").map(row => row.item_id),
          expected ? [expected] : []
        );
      });
    }
  });

  it('should match tracks despite case differences in their path, but prefer an exact match', async () => {
    for (const id of ['case', 'a-other-case', 'exact', 'spaces']) {
      addTrack(id);
    }
    execute(
      "UPDATE media_file SET path = 'Artist/ALBUM/Case.mp3' WHERE id = 'case'",
      "UPDATE media_file SET path = 'Artist/album/exact.mp3', title = 'exact' WHERE id = 'a-other-case'",
      "UPDATE media_file SET title = 'spaces ' WHERE id = 'spaces'"
    );

    await fullSync(['case', 'exact', 'spaces'].map(id => ({ id, playCount: 2 })));

    assert.deepStrictEqual(select("SELECT item_id FROM annotation WHERE item_type = 'media_file' ORDER BY item_id"), [
      { item_id: 'case' },
      { item_id: 'exact' }
    ]);
  });

  it('should not give the plays of a missing file to another file with the same name', async () => {
    addTrack('gone', { file: 'Intro', missing: 1 });
    addTrack('other', { file: 'Intro', folder: 'Other Artist/Album' });
    await fullSync([{ id: 'Intro', playCount: 3 }]);
    assert.deepStrictEqual(select('SELECT * FROM annotation'), []);
  });

  it('should prefer a present file with another case to a missing one', async () => {
    addTrack('gone', { file: 't1', missing: 1 });
    addTrack('present', { file: 't1', folder: 'Artist/ALBUM' });
    await fullSync([{ id: 't1', playCount: 3 }]);
    assert.deepStrictEqual(select("SELECT item_id FROM annotation WHERE item_type = 'media_file'"), [{ item_id: 'present' }]);
  });

  it('should ignore missing files', async () => {
    addTrack('moved-old', { file: 'moved', missing: 1 });
    addTrack('moved-new', { file: 'moved' });
    addTrack('deleted', { missing: 1 });
    execute("INSERT INTO annotation (user_id, item_id, item_type, play_count) VALUES ('oldest', 'moved-old', 'media_file', 7)");

    await fullSync([
      { id: 'moved', playCount: 7 },
      { id: 'deleted', playCount: 3 }
    ]);

    assert.deepStrictEqual(select('SELECT item_id, play_count FROM annotation ORDER BY item_id'), [
      { item_id: 'al1', play_count: 7 },
      { item_id: 'ar1', play_count: 7 },
      { item_id: 'moved-new', play_count: 7 },
      { item_id: 'moved-old', play_count: 7 }
    ]);
  });

  it('should refresh average ratings with the ratings of all users', async () => {
    addTrack('rated');
    addTrack('unrated');
    execute(
      "UPDATE media_file SET average_rating = 2 WHERE id = 'unrated'",
      `INSERT INTO annotation (user_id, item_id, item_type, rating) VALUES
        ('newest', 'rated', 'media_file', 2), ('newest', 'unrated', 'media_file', 0), ('newest', 'al1', 'album', 4)`
    );

    await fullSync([{ id: 'rated', rating: 100 }]);

    assert.deepStrictEqual(
      select('SELECT id, average_rating FROM media_file UNION SELECT id, average_rating FROM album ORDER BY id'),
      [
        { id: 'al1', average_rating: 4 },
        { id: 'rated', average_rating: 3.5 },
        { id: 'unrated', average_rating: 0 }
      ]
    );
  });

  describe('rated and loved dates', () => {
    const LAST_PLAYED = Date.UTC(2024, 5, 15, 10);
    const OLDER = Date.UTC(2020, 0, 1);
    const NEWER = Date.UTC(2026, 0, 1);
    const played = { lastPlayed: '15/06/2024 12:00', rating: 80, love: 'L' };
    const tracks = [
      { id: 'created', ...played },
      { id: 'never-played', rating: 80, love: 'L' },
      { id: 'older', ...played },
      { id: 'newer', ...played },
      { id: 'unchanged', ...played }
    ];
    const dates = () =>
      Object.fromEntries(
        select('SELECT item_id, rated_at, starred_at FROM annotation').map(row => [row.item_id, [row.rated_at, row.starred_at]])
      );

    beforeEach(() => {
      for (const { id } of tracks) {
        addTrack(id);
      }
      execute(
        `INSERT INTO annotation (user_id, item_id, item_type, rating, starred, rated_at, starred_at) VALUES
          ('oldest', 'older', 'media_file', 3, 0, ${OLDER}, ${OLDER}),
          ('oldest', 'newer', 'media_file', 3, 0, ${NEWER}, ${NEWER}),
          ('oldest', 'unchanged', 'media_file', 4, 1, NULL, NULL)`
      );
    });

    for (const first of [false, true]) {
      it(`should use the last played date when a rating or a love changes, unless a newer date exists${first ? ', with --first' : ''}`, async () => {
        await fullSync(tracks, { first });
        assert.deepStrictEqual(dates(), {
          created: [LAST_PLAYED, LAST_PLAYED],
          'never-played': [null, null],
          older: [LAST_PLAYED, LAST_PLAYED],
          newer: [NEWER, NEWER],
          unchanged: [null, null],
          al1: [LAST_PLAYED, null],
          ar1: [LAST_PLAYED, null]
        });
      });
    }
  });

  describe('malformed CSV rows', () => {
    const annotations = () =>
      select("SELECT item_id, play_count, rating, starred FROM annotation WHERE item_type = 'media_file' ORDER BY item_id");
    const onlyT2Updated = [
      { item_id: 't1', play_count: 5, rating: 0, starred: 0 },
      { item_id: 't2', play_count: 9, rating: 0, starred: 0 }
    ];
    const messages = (method: 'warn' | 'error') => {
      const mocked = mock.method(console, method, () => {});
      return () => mocked.mock.calls.map(call => String(call.arguments[0]));
    };

    beforeEach(() => {
      addTrack('t1');
      addTrack('t2');
      execute("INSERT INTO annotation (user_id, item_id, item_type, play_count) VALUES ('oldest', 't1', 'media_file', 5)");
    });

    afterEach(() => mock.restoreAll());

    const start = 'M:\\Artist\\Album;t1.mp3;Album;t1';
    const rows = [
      { name: 'a row cut short', row: 'Total' },
      { name: 'a row without play count', row: start },
      { name: 'a row cut after the play count', row: `${start};Unknown;50` },
      { name: 'a row without its last column', row: `${start};Unknown;50;100;L` },
      { name: 'columns shifted by a delimiter, with an empty last column', row: `${start}; live;;50;100;L;` },
      { name: 'columns shifted by a delimiter, with a date', row: `${start}; live;15/06/2024 12:00;50;100;;0` },
      { name: 'columns shifted by a delimiter, never played', row: `${start}; live;Unknown;50;100;;0` },
      { name: 'columns shifted by a delimiter, with digits', row: `${start}; 1999 remaster;15/06/2024 12:00;50;100;;0` },
      { name: 'a play count which is not a number', row: `${start};Unknown;many;100;;0` },
      { name: 'a play count with a separator', row: `${start};Unknown;1,234;100;;0` },
      { name: 'a negative play count', row: `${start};Unknown;-1;100;;0` }
    ];
    for (const { name, row } of rows) {
      for (const first of [false, true]) {
        it(`should ignore ${name}${first ? ' with --first' : ''}, and sync the other ones`, async () => {
          await fullSync([{ id: 't2', playCount: 9 }], { first }, [row]);
          assert.deepStrictEqual(annotations(), onlyT2Updated);
        });
      }
    }

    it('should ignore columns shifted after the play count', async () => {
      fs.writeFileSync(
        'export.csv',
        [
          '<File path>;<Filename>;<Folder>;<Play Count>;<Title>;<Rating>;<Love>;<Last Played>;<Skip Count>',
          'M:\\Artist\\Album;t1.mp3;Album;50;t1; live;100;L;Unknown;0',
          'M:\\Artist\\Album;t2.mp3;Album;9;t2;;;Unknown;0'
        ].join('\n')
      );
      await syncExport();
      assert.deepStrictEqual(annotations(), onlyT2Updated);
    });

    it('should accept columns exported twice or without name', async () => {
      fs.writeFileSync(
        'export.csv',
        [
          '<File path>;<Filename>;<Folder>;<Title>;<Last Played>;<Play Count>;<Rating>;<Love>;<Skip Count>;<Rating>;;',
          'M:\\Artist\\Album;t1.mp3;Album;t1; live;Unknown;50;100;L;0;100;;',
          'M:\\Artist\\Album;t2.mp3;Album;t2;Unknown;9;;;0;;;'
        ].join('\n')
      );
      await syncExport();
      assert.deepStrictEqual(annotations(), onlyT2Updated);
    });

    it('should accept empty values', async () => {
      await fullSync([], {}, [`${start};;;80;;`]);
      assert.deepStrictEqual(select("SELECT play_count, rating FROM annotation WHERE item_id = 't1'"), [
        { play_count: 5, rating: 4 }
      ]);
    });

    it('should tell how many rows were ignored, and which ones with --verbose', async () => {
      const warnings = messages('warn');
      const errors = messages('error');
      await fullSync([{ id: 't2', playCount: 9 }], { verbose: true }, [
        'Total',
        `${start};Unknown;6;;;0`,
        `${start};Unknown;many;;;0`
      ]);
      assert.deepStrictEqual(errors(), [
        'malformed CSV row ignored around line 3: Total',
        `malformed CSV row ignored around line 5: ${start};Unknown;many;0;0;0`
      ]);
      assert.deepStrictEqual(warnings(), ['2 malformed CSV rows ignored']);
    });

    it('should only tell how many rows were ignored without --verbose', async () => {
      const warnings = messages('warn');
      const errors = messages('error');
      await fullSync([{ id: 't2', playCount: 9 }], { verbose: false }, ['Total']);
      assert.deepStrictEqual(errors(), []);
      assert.deepStrictEqual(warnings(), ['1 malformed CSV rows ignored (use --verbose to see them)']);
    });

    it('should not warn when every row is fine', async () => {
      const warnings = messages('warn');
      await fullSync([{ id: 't2', playCount: 9 }]);
      assert.deepStrictEqual(warnings(), []);
    });
  });

  describe('last played dates', () => {
    it('should stop without changing anything when a date does not match the format', async () => {
      addTrack('t1');
      addTrack('t2');
      await assert.rejects(
        fullSync([
          { id: 't1', playCount: 1, lastPlayed: '06/07/2024 12:00' },
          { id: 't2', playCount: 1, lastPlayed: '06/15/2024 12:00' }
        ]),
        /"06\/15\/2024 12:00" does not match the datetime format "DD\/MM\/YYYY HH:mm"/
      );
      assert.deepStrictEqual(select('SELECT * FROM annotation'), []);
    });

    it('should accept tracks never played and hours skipped by daylight saving time', async () => {
      addTrack('t1');
      addTrack('t2');
      await fullSync([
        { id: 't1', rating: 60, lastPlayed: 'Unknown' },
        { id: 't2', playCount: 1, lastPlayed: '31/03/2024 02:30' }
      ]);
      const [t1, t2] = select("SELECT play_date FROM annotation WHERE item_type = 'media_file' ORDER BY item_id");
      assert.strictEqual(t1.play_date, null);
      assert.strictEqual(typeof t2.play_date, 'number');
    });
  });

  describe('play counts', () => {
    // Navidrome has 5 plays for each track
    const cases = [
      { musicBee: 0, first: 5, regular: 5 },
      { musicBee: 4, first: 9, regular: 5 },
      { musicBee: 5, first: 10, regular: 5 },
      { musicBee: 6, first: 11, regular: 6 }
    ];

    for (const mode of ['first', 'regular'] as const) {
      it(`should ${mode === 'first' ? 'add both counts with --first' : 'keep the highest count without --first'}`, async () => {
        for (const { musicBee } of cases) {
          addTrack(`t${musicBee}`);
          execute(
            `INSERT INTO annotation (user_id, item_id, item_type, play_count) VALUES ('oldest', 't${musicBee}', 'media_file', 5)`
          );
        }

        await fullSync(
          cases.map(({ musicBee }) => ({ id: `t${musicBee}`, playCount: musicBee, rating: 60 })),
          { first: mode === 'first' }
        );

        assert.deepStrictEqual(
          select("SELECT item_id, play_count FROM annotation WHERE item_type = 'media_file' ORDER BY item_id"),
          cases.map(c => ({ item_id: `t${c.musicBee}`, play_count: c[mode] }))
        );
      });
    }
  });
});
