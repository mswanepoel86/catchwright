// Stands in for `stryker run <config>` in unit tests: behaves like an in-place run that was
// cut short (source left mutated, setup file left behind), then writes a report, or hangs.
import { readFileSync, writeFileSync } from 'node:fs';
const config = JSON.parse(readFileSync(process.argv[process.argv.length - 1], 'utf8'));
const file = config.mutate[0].split(':')[0];
writeFileSync(file, '/* instrumented */\n');
writeFileSync('stryker-setup-0.js', '');
if (process.env.FAKE_STRYKER === 'hang') setInterval(() => {}, 1000);
else if (process.env.FAKE_STRYKER !== 'noreport') {
  const at = (line, column) => ({ line, column });
  const mutant = (line, status, replacement) => ({
    id: String(line), mutatorName: 'ConditionalExpression', replacement, status,
    location: { start: at(line, 7), end: at(line, 13) },
  });
  writeFileSync(config.jsonReporter.fileName, JSON.stringify({
    framework: { name: 'StrykerJS', version: '0.0.0-fake' },
    files: { [file]: { mutants: [mutant(2, 'Killed', 'true'), mutant(2, 'Survived', 'false'), mutant(9, 'Killed', 'true')] } },
  }));
}
