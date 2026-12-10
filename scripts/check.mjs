import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
for (const dir of ['src','scripts','tests','public','api']) {
  for (const file of readdirSync(dir).filter(f=>/\.(mjs|js)$/.test(f))) {
    const p=spawnSync(process.execPath,['--check',`${dir}/${file}`],{stdio:'inherit'});
    if (p.status) process.exit(p.status);
  }
}
console.log('Syntax checks passed.');
