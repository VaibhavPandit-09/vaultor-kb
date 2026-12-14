import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export const seed = 'vaultor-next-notes-startup-v1';
const sha = bytes => createHash('sha256').update(bytes).digest();
const identity = key => {
  const digest = sha(seed + ':' + key).subarray(0, 16);
  digest[6] = (digest[6] & 15) | 64;
  digest[8] = (digest[8] & 63) | 128;
  const hex = digest.toString('hex');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
};
export const noteTitle = number => 'Startup fixture note ' + String(number).padStart(5,'0');
export const noteText = title => seed + ' — ' + title + '. Synthetic saved body for Library startup qualification.';

export function buildArchive(count) {
  assert([70, 5000].includes(count));
  const groups = count === 5000 ? 80 : 8;
  const collections = Array.from({length:groups}, (_, i) => ({
    id:identity('collection:'+i), name:'Startup fixture collection '+(i+1), parent:null,
  }));
  const resources = Array.from({length:count}, (_, i) => {
    const title = noteTitle(i+1);
    return {id:identity('note:'+i), title, revision:1, updated:'2026-01-01T00:00:00Z',
      content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:noteText(title)}]}]}};
  });
  const manifest = {format:'vaultor-next-portable',version:1,resources,collections,
    memberships:resources.map((note,i)=>[note.id,collections[i%groups].id]),originals:[],settings:{}};
  const bytes = Buffer.from(JSON.stringify(manifest));
  const header = Buffer.alloc(48);
  header.write('VAULTOR1');
  header.writeBigUInt64LE(BigInt(bytes.length),8);
  const manifestHash = sha(bytes);
  manifestHash.copy(header,16);
  const archive = Buffer.concat([header,bytes]);
  return {archive, receipt:{seed,notes:count,collections:groups,bytes:archive.length,
    manifestSHA256:manifestHash.toString('hex'),archiveSHA256:sha(archive).toString('hex')}};
}

if (process.argv[2] === '--generate') {
  const dir = process.argv[3];
  assert(dir, 'Supply a disposable output directory');
  const receipts = [];
  for (const count of [70,5000]) {
    const {archive,receipt} = buildArchive(count);
    const path = join(dir,'startup-'+count+'.vaultor');
    await writeFile(path,archive,{flag:'wx'});
    assert.deepEqual(sha(await readFile(path)),sha(archive));
    receipts.push(receipt);
  }
  await writeFile(join(dir,'startup-manifest.json'),JSON.stringify(receipts,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(receipts));
}
