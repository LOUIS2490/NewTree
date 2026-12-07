import {build} from 'esbuild';
import {readFile,writeFile} from 'node:fs/promises';
const source="export {pbkdf2Async} from '@noble/hashes/pbkdf2.js'; export {sha256} from '@noble/hashes/sha2.js';";
const result=await build({stdin:{contents:source,resolveDir:process.cwd(),sourcefile:'password-kdf-entry.mjs'},bundle:true,platform:'browser',target:'es2022',format:'iife',globalName:'NewTreePasswordKdf',write:false,legalComments:'inline'});
await writeFile(new URL('../vendor/password-kdf.mjs',import.meta.url),'// Generated from @noble/hashes 2.0.1 (MIT); rebuild with node scripts/build-password-kdf.mjs.\n'+result.outputFiles[0].text+'\nexport {NewTreePasswordKdf};\n');
await writeFile(new URL('../vendor/LICENSE-noble-hashes.txt',import.meta.url),await readFile(new URL('../node_modules/@noble/hashes/LICENSE',import.meta.url)));
console.log('Vendored password KDF rebuilt from pinned source.');
