// Builds the committed bundles. OpenChamber installs the package without building,
// so status/main.js, service/main.js and the helper exe live in the package.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');

function buildHelper(): void {
  const out = resolve(root, 'helper', 'focus-guard-host.exe');
  const source = resolve(root, 'helper', 'FocusGuardHost.cs');
  const csc = process.env.WINDIR
    ? resolve(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    : null;
  if (!csc || !existsSync(csc)) {
    if (existsSync(out)) {
      console.log('helper/focus-guard-host.exe  kept existing (csc.exe not found)');
      return;
    }
    throw new Error('Cannot compile the helper: .NET Framework csc.exe was not found.');
  }
  const result = spawnSync(
    csc,
    [
      '/nologo',
      '/target:winexe',
      '/platform:anycpu',
      '/optimize+',
      `/out:${out}`,
      '/r:System.Web.Extensions.dll',
      source,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) {
    console.error(result.stdout, result.stderr);
    throw new Error('Helper compilation failed.');
  }
  console.log('helper/focus-guard-host.exe  built');
}

const targets = [
  { entry: 'src/status/main.ts', out: 'status/main.js', node: false },
  { entry: 'src/service/main.ts', out: 'service/main.js', node: true },
];

buildHelper();

for (const target of targets) {
  const result = await Bun.build({
    entrypoints: [resolve(root, target.entry)],
    format: target.node ? 'esm' : 'iife',
    target: target.node ? 'node' : 'browser',
    minify: !target.node,
  });
  const artifact = result.outputs[0];
  if (!result.success || !artifact) {
    console.error(result.logs.map((log) => log.message).join('\n') || `Build failed: ${target.entry}`);
    process.exit(1);
  }
  const outPath = resolve(root, target.out);
  mkdirSync(dirname(outPath), { recursive: true });
  await writeFile(outPath, await artifact.text());
  console.log(`${target.out}  ${(artifact.size / 1024).toFixed(1)} KB`);
}
