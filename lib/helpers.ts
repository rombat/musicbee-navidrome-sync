import dayjs, { type Dayjs } from 'dayjs';
import utc from 'dayjs/plugin/utc.js';

dayjs.extend(utc);

type MBTrackForMatch = { filePath: string; filename: string };
type WithPath = { path: string };

/**
 * Normalize path to use forward slashes
 */
const normalizePath = (path: string): string => path.replace(/\\/g, '/');

/**
 * Get path segments
 */
const getSegments = (path: string): string[] => normalizePath(path).split('/');

/**
 * Find best match for a given MusicBee track based on filename and path segments
 */
const findBestMatch = <T extends WithPath>(
  mbTrack: MBTrackForMatch,
  ndTracks: ReadonlyArray<T | null | undefined>,
  ignoreCase = false
): T | undefined => {
  const fold = (text: string): string => (ignoreCase ? text.normalize('NFC').toLowerCase() : text);
  const mbTrackSegments = getSegments(fold(mbTrack.filePath)).reverse();
  mbTrackSegments.unshift(fold(mbTrack.filename));
  let bestMatch: T | undefined;
  let bestMatchScore = 0;

  ndTracks
    .filter((t): t is T => Boolean(t))
    .forEach(ndTrack => {
      const ndTrackSegments = getSegments(fold(ndTrack.path)).reverse();
      let matchScore = 0;

      if (mbTrackSegments[0] !== ndTrackSegments[0]) {
        return;
      }
      for (let i = 1; i <= Math.min(mbTrackSegments.length, ndTrackSegments.length); i++) {
        if (mbTrackSegments[i] === ndTrackSegments[i]) {
          matchScore++;
        } else {
          break;
        }
      }
      if (matchScore > bestMatchScore) {
        bestMatchScore = matchScore;
        bestMatch = ndTrack;
      }
    });

  return bestMatch;
};

/**
 * Number of folders a MusicBee track and a Navidrome track have in common, starting from the file
 */
const getMatchScore = (mbTrack: MBTrackForMatch, ndTrack: WithPath): number => {
  const fold = (path: string): string[] => getSegments(path.normalize('NFC').toLowerCase()).reverse();
  const mbFolders = fold(mbTrack.filePath);
  const ndFolders = fold(ndTrack.path).slice(1);
  let score = 0;
  while (score < mbFolders.length && mbFolders[score] === ndFolders[score]) {
    score++;
  }
  return score;
};

/**
 * Safe date comparison - handles dayjs objects vs database strings
 * All comparisons are done in UTC to ensure consistency
 * dateA usually comes from CSV (already a dayjs UTC object)
 * dateB usually comes from the database, as a UTC-formatted string or Unix milliseconds (Navidrome >= 0.66.0)
 */
const isDateAfter = (dateA: Dayjs | string | number | null | undefined, dateB: string | number | null | undefined): boolean => {
  if (!dateA) {
    return false;
  }
  if (!dateB) {
    return true;
  }

  const dayjsA = dayjs.isDayjs(dateA) ? dateA : dayjs.utc(dateA);
  const dayjsB = dayjs.utc(dateB);

  return dayjsA.isAfter(dayjsB);
};

export type { MBTrackForMatch, WithPath };
export { findBestMatch, getMatchScore, isDateAfter };
