import {readFile} from 'node:fs/promises';
import {liveTarget, probeLive} from '../src/live-probe.js';

try {
  const [config, ...extra] = process.argv.slice(2);
  if (!config || extra.length) throw new Error('Usage: npm run probe:live -- path/to/target.json');
  const target = liveTarget(JSON.parse(await readFile(config, 'utf8')));
  console.log(JSON.stringify(await probeLive(target), null, 2));
} catch (error) {
  console.error(error instanceof Error && /Supply|Caller|Usage|disabled/.test(error.message) ? error.message : 'Live readiness probe failed; verify target, credentials, and read permissions.');
  process.exitCode = 1;
}
