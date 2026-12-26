import assert from 'node:assert';
import { describe, it } from 'node:test';

import { findBestMatch, getMatchScore } from '../lib/helpers.js';

describe('findBestMatch', () => {
  it('should return the best matching path', () => {
    const mbTrack = {
      filePath: 'V:\\data\\media\\music\\Soundtracks Author\\Carpenter Brut\\Carpenter Brut - 2018 - Leather Teeth',
      filename: '01 - Leather Teeth.mp3'
    };
    const ndTracks = [
      {
        path: '/music/lidarr/Electro Retrowave/Carpenter Brut/Carpenter Brut - 2018 - Leather Teeth/01 - Leather Teeth.mp3'
      },
      {
        path: '/music/lidarr/Soundtracks Author/Carpenter Brut/Carpenter Brut - 2018 - Leather Teeth/01 - Leather Teeth.mp3'
      }
    ];
    const expectedMatch = {
      path: '/music/lidarr/Soundtracks Author/Carpenter Brut/Carpenter Brut - 2018 - Leather Teeth/01 - Leather Teeth.mp3'
    };
    const result = findBestMatch(mbTrack, ndTracks);
    assert.deepStrictEqual(result, expectedMatch);
  });

  it('should handle paths with different lengths', () => {
    const mbTrack = { filePath: 'V:\\data\\media\\music\\Short Path', filename: 'File.mp3' };
    const ndTracks = [
      { path: '/music/whatever/longer/length/Short Path/File.mp3' },
      { path: '/music/lidarr/Short Path/Another File.mp3' }
    ];
    const expectedMatch = { path: '/music/whatever/longer/length/Short Path/File.mp3' };
    const result = findBestMatch(mbTrack, ndTracks);
    assert.deepStrictEqual(result, expectedMatch);
  });

  it('should only ignore case when asked to', () => {
    const mbTrack = { filePath: 'M:\\Music\\Harmonies of Heaven', filename: '01 - True Light (outro).m4a' };
    const ndTracks = [{ path: 'Music/Harmonies of heaven/01 - True Light (Outro).m4a' }];
    assert.strictEqual(findBestMatch(mbTrack, ndTracks), undefined);
    assert.strictEqual(findBestMatch(mbTrack, ndTracks, true), ndTracks[0]);
  });

  it('should return undefined if no match is found', () => {
    const mbTrack = { filePath: 'V:\\data\\media\\music\\Nonexistent Path', filename: 'Nonexistent File.mp3' };
    const ndTracks = [
      {
        path: '/music/lidarr/Electro Retrowave/Carpenter Brut/Carpenter Brut - 2018 - Leather Teeth/01 - Leather Teeth.mp3'
      },
      {
        path: '/music/lidarr/Soundtracks Author/Carpenter Brut/Carpenter Brut - 2018 - Leather Teeth/01 - Leather Teeth.mp3'
      }
    ];
    const result = findBestMatch(mbTrack, ndTracks);
    assert.strictEqual(result, undefined);
  });

  it('should return undefined if same filename but no matching path', () => {
    const mbTrack = { filePath: 'V:\\data\\media\\music\\Nonexistent Path', filename: '01 - Leather Teeth.mp3' };
    const ndTracks = [
      {
        path: '/music/lidarr/Electro Retrowave/Carpenter Brut/Carpenter Brut - 2018 - Leather Teeth/01 - Leather Teeth.mp3'
      },
      {
        path: '/music/lidarr/Soundtracks Author/Carpenter Brut/Carpenter Brut - 2018 - Leather Teeth/01 - Leather Teeth.mp3'
      }
    ];
    const result = findBestMatch(mbTrack, ndTracks);
    assert.strictEqual(result, undefined);
  });
});

describe('getMatchScore', () => {
  const cases = [
    { name: 'the whole Navidrome path', mb: 'M:\\Music\\Artist\\Album', nd: 'Music/Artist/Album/Song.mp3', score: 3 },
    { name: 'the same path on both sides', mb: 'Music/Artist/Album', nd: 'Music/Artist/Album/Song.mp3', score: 3 },
    { name: 'a longer MusicBee path', mb: 'M:\\data\\media\\Artist\\Album', nd: 'Artist/Album/Song.mp3', score: 2 },
    { name: 'a longer Navidrome path', mb: 'Artist\\Album', nd: '/srv/music/Artist/Album/Song.mp3', score: 2 },
    { name: 'different roots', mb: 'V:\\data\\Artist\\Album', nd: '/music/lidarr/Artist/Album/Song.mp3', score: 2 },
    { name: 'mixed separators', mb: 'M:/Music\\Artist', nd: 'Music/Artist/Song.mp3', score: 2 },
    { name: 'a repeated folder name', mb: 'M:\\Queen\\Queen', nd: 'Queen/Queen/Song.mp3', score: 2 },
    { name: 'another case', mb: 'M:\\ARTIST\\album', nd: 'Artist/Album/Song.mp3', score: 2 },
    { name: 'accents in another case and encoding', mb: 'M:\\Été\\École', nd: 'ÉTÉ/ÉCOLE/Song.mp3'.normalize('NFD'), score: 2 },
    { name: 'another artist, whatever is above', mb: 'M:\\Music\\A\\Live\\CD1', nd: 'Music/B/Live/CD1/Song.mp3', score: 2 },
    { name: 'another parent folder', mb: 'M:\\Music\\Artist\\Album', nd: 'Music/Artist/Other/Song.mp3', score: 0 },
    { name: 'a folder name which only starts the same', mb: 'M:\\Artist\\Live', nd: 'Artist/Live 2/Song.mp3', score: 0 },
    { name: 'a folder named like the file', mb: 'M:\\Artist\\Song.mp3', nd: 'Artist/Song.mp3', score: 0 },
    { name: 'a file without any folder', mb: 'M:\\Artist', nd: 'Song.mp3', score: 0 }
  ];

  for (const { name, mb, nd, score } of cases) {
    it(`should be ${score} with ${name}`, () => {
      assert.strictEqual(getMatchScore({ filePath: mb, filename: 'Song.mp3' }, { path: nd }), score);
    });
  }

  it('should be the highest for the file chosen by findBestMatch', () => {
    const mbTrack = { filePath: 'M:\\Music\\B\\Live\\CD1', filename: 'Song.mp3' };
    const ndTracks = ['A/Live/CD1', 'B/Studio/CD1', 'B/live/CD1', 'Other/CD1', 'CD1'].map(folder => ({
      path: `Music/${folder}/Song.mp3`
    }));
    const best = findBestMatch(mbTrack, ndTracks, true);
    assert.strictEqual(best, ndTracks[2]);
    for (const other of ndTracks.filter(ndTrack => ndTrack !== best)) {
      assert.ok(getMatchScore(mbTrack, other) < getMatchScore(mbTrack, ndTracks[2]), other.path);
    }
  });
});
