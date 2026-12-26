// Run in its own process by syncRules.test.ts: a full sync interrupted by Ctrl+C at the moment given as argument
import { MBNDSynchronizer } from '../../lib/MBNDSynchronizer.js';

const interrupt = () => {
  process.emit('SIGINT');
};

const synchronizer = new MBNDSynchronizer({
  csv: 'export.csv',
  db: 'navidrome.db',
  datetimeFormat: 'DD/MM/YYYY HH:mm',
  verbose: true
});
if (process.argv[2] === 'after writing the tracks') {
  synchronizer.albumsSync = async () => {
    interrupt();
    return 0;
  };
}
await synchronizer.run('fullSync');
interrupt();
