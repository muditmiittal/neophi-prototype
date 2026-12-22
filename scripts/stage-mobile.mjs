import { cp, readFile, rm, writeFile } from 'node:fs/promises';

const from = new URL('../dist/', import.meta.url);
const to = new URL('../dist-mobile/', import.meta.url);
await rm(to, { recursive: true, force: true });
await cp(from, to, { recursive: true });
const shell = await readFile(new URL('app/index.html', from), 'utf8');
await writeFile(new URL('index.html', to), shell);
const { appName } = JSON.parse(await readFile(new URL('../app.config.json', import.meta.url), 'utf8'));
await writeFile(new URL('../ios/Brand.xcconfig', import.meta.url), `APP_DISPLAY_NAME = ${appName}\n`);
