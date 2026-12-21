import { readFile, writeFile } from 'node:fs/promises';

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const pkg = await readJson('package.json');
if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) throw new Error('Version must have x.y.z format');
const manifest = await readJson('manifest.json');
const versions = await readJson('versions.json');
manifest.version = pkg.version;
versions[pkg.version] = manifest.minAppVersion;
await writeFile('manifest.json', `${JSON.stringify(manifest, null, '\t')}\n`);
await writeFile('versions.json', `${JSON.stringify(versions, null, '\t')}\n`);
