// Shared sharp instance, configured once at module load.
//
// libvips keeps an operation cache (up to ~50 MB by default) and runs one
// worker thread per CPU. This app processes at most a few small uploads at a
// time, so trade a little speed for a much smaller, steadier native footprint.
import sharp from 'sharp';

sharp.cache(false);
sharp.concurrency(1);

export default sharp;
