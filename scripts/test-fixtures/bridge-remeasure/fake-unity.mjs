// A stand-in for the Unity CLI in the snapshot test of scripts/test-bridge-remeasure.mjs (BRM-13): it answers
// --version, refuses --compact on `commands` as a CLI older than 1.4.0 would, and answers `command --detail full`
// from the fixtures beside it; FAKE_UNITY_NO_EDITOR=1 makes the catalog call answer like a closed editor.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const answer = (file) => { process.stdout.write(fs.readFileSync(path.join(here, file), 'utf8')); process.exit(0); };

if (args[0] === '--version') { process.stdout.write('1.4.0\n'); process.exit(0); }
if (args[0] === 'commands') {
    if (args.includes('--compact')) { process.stderr.write("error: unknown option '--compact'\n"); process.exit(2); }
    answer(path.join('before', 'cli-tree.json'));
}
if (args[0] === 'command') {
    if (process.env.FAKE_UNITY_NO_EDITOR === '1') {
        process.stdout.write('{"success":false,"data":null,"errors":[{"code":"EDITOR_NOT_RUNNING"}]}\n');
        process.exit(12);
    }
    answer(path.join('after', 'catalog.json'));
}
process.stderr.write(`fake-unity: unexpected arguments ${args.join(' ')}\n`);
process.exit(2);
