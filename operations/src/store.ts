import {writePrivateJson, privateDirectory} from './storage.js';
import {mkdir, readdir, readFile, writeFile, rename, lstat, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {Investigation} from './types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export class Store {
  private tail: Promise<unknown> = Promise.resolve();
  private queue<T>(work:()=>Promise<T>):Promise<T>{const pending=this.tail.then(work);this.tail=pending.catch(()=>undefined);return pending;}
  async drain(){await this.tail;}
  load(id:string){return this.queue(()=>this.loadRecord(id));}
  list(){return this.queue(()=>this.listRecords());}
  save(item:Investigation){return this.queue(()=>this.saveRecord(item));}
  constructor(private directory: string) {}
  async initialize() {await privateDirectory(this.directory);await this.list();}
  private async loadRecord(id: string): Promise<Investigation | undefined> {
    if (!UUID.test(id)) return;
    const path = join(this.directory, `${id}.json`);
    try {
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size > 1048576) return;
      const record = JSON.parse(await readFile(path, 'utf8'));
      const item = record.investigation;
      if (record.schemaVersion !== 1 || item?.id !== id || !['local-lab', 'aws-mock'].includes(item.environment) || !Array.isArray(item.evidence) || !Array.isArray(item.findings) || typeof item.savedAt !== 'string' || !Number.isFinite(Date.parse(item.savedAt))) return;
      if (Date.now() - Date.parse(item.savedAt) > 30 * 86400000) {await unlink(path); return;}
      return item;
    } catch {return;}
  }
  private async listRecords() {
    const files = (await readdir(this.directory)).filter(file => UUID.test(file.replace(/\.json$/, '')) && file.endsWith('.json'));
    const records = await Promise.all(files.slice(0, 100).map(file => this.loadRecord(file.slice(0, -5))));
    return records.filter((item): item is Investigation => !!item).sort((a, b) => b.savedAt!.localeCompare(a.savedAt!));
  }
  private async saveRecord(item: Investigation) {
    if (!UUID.test(item.id)) throw new Error('Invalid investigation identifier.');
    const current = await this.loadRecord(item.id);
    if (current) return current;
    if ((await this.listRecords()).length >= 50) throw new Error('The local store holds at most 50 summaries.');
    const saved = {...item, savedAt: new Date().toISOString()};
    const content = JSON.stringify({schemaVersion: 1, investigation: saved}, null, 2);
    if (Buffer.byteLength(content) > 1048576) throw new Error('Summary exceeds the storage size limit.');
    await writePrivateJson(join(this.directory, `${item.id}.json`), {schemaVersion: 1, investigation: saved});
    return saved;
  }
}
