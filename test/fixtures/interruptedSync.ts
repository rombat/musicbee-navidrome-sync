// Run in its own process by syncRules.test.ts: a first full sync interrupted at the moment given as argument
import { MBNDSynchronizer } from '../../lib/MBNDSynchronizer.js';

const interrupt = () => {
  process.emit('SIGINT');
};

const synchronizer = new MBNDSynchronizer({
  csv: 'export.csv',
  db: 'navidrome.db',
  datetimeFormat: 'DD/MM/YYYY HH:mm',
  first: true,
  verbose: true
});
if (process.argv[2] === 'after writing the tracks') {
  synchronizer.albumsSync = async () => {
    interrupt();
    return 0;
  };
}
if (process.argv[2] === 'killed after writing the tracks') {
  synchronizer.albumsSync = async () => {
    process.kill(process.pid, 'SIGKILL');
    return new Promise(() => {}); // the signal may take a moment
  };
}
await synchronizer.run('fullSync');
interrupt();
