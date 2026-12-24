import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { FamilySongError, songFailure } from './library.mjs';

const states = ['pending', 'running', 'succeeded', 'failed', 'skipped', 'cancelled'];
const remaining = item => ['pending', 'running'].includes(item.state);
const storageError = () => new FamilySongError('FAMILY_BATCH_STORAGE', '批量任务记录保存失败，已停止提交后续歌曲。请恢复目录访问后继续。');
const valid = value => value?.schema === 1 && typeof value.id === 'string' && value.id.length > 0 &&
  ['original', 'cover'].includes(value.mode) && typeof value.voice === 'string' && typeof value.dismissed === 'boolean' &&
  Array.isArray(value.items) && value.items.length > 0 && new Set(value.items.map(item => item?.itemId)).size === value.items.length &&
  value.items.every(item => typeof item?.itemId === 'string' && item.itemId && /^[a-f0-9]{64}$/.test(item.id) &&
    typeof item.sourceId === 'string' && typeof item.title === 'string' && Number.isInteger(item.pitch) && item.pitch >= -24 && item.pitch <= 24 &&
    states.includes(item.state) && typeof item.message === 'string');

export class SongBatch {
  constructor(service, { file } = {}) {
    this.service = service;
    this.file = file;
    this.document = null;
    this.running = false;
    this.stopping = false;
    this.closed = false;
    this.changing = false;
    this.current = '';
    this.error = null;
    this.loadError = null;
    this.pending = Promise.resolve();
    this.writes = Promise.resolve();
  }
  async open() {
    if (!this.file) return this.status();
    try {
      const value = JSON.parse(await readFile(this.file, 'utf8'));
      if (!valid(value)) throw Error('Invalid batch');
      // Interrupted work is checked against the cache only after manual resume.
      this.document = { ...value, items: value.items.map(item => ({ ...item, state: item.state === 'running' ? 'pending' : item.state })) };
    } catch (error) {
      if (error.code !== 'ENOENT') this.loadError = new FamilySongError('FAMILY_BATCH_INVALID_FILE', '批量任务记录无法读取，原文件已保留。请恢复任务记录后重新加载模块。');
    }
    return this.status();
  }
  status() {
    const error = this.loadError || this.error;
    if (!this.document) return error ? { blocked: Boolean(this.loadError), error: error.message } : null;
    const { id, mode, items, dismissed } = this.document;
    const count = state => items.filter(item => item.state === state).length;
    const pendingCount = items.filter(remaining).length;
    return { id, label: mode === 'original' ? '全部本地生成' : '全部音色生成', total: items.length,
      running: this.running, stopping: this.stopping, current: this.current,
      succeeded: count('succeeded'), failed: count('failed'), skipped: count('skipped'), cancelled: count('cancelled'),
      pendingCount, canResume: !dismissed && !this.running && pendingCount > 0,
      canRetry: !dismissed && !this.running && count('failed') > 0,
      needsDecision: !dismissed && !this.running && (pendingCount > 0 || count('failed') > 0),
      blocked: Boolean(this.loadError), error: error?.message || '',
      failedItems: items.filter(item => item.state === 'failed').map(item => ({ itemId: item.itemId, title: item.title, message: item.message })),
      details: items.filter(item => item.message).map(item => item.title + '：' + item.message) };
  }
  persist(document = this.document) {
    if (!this.file) return Promise.resolve();
    const text = JSON.stringify(document, null, 2);
    const write = this.writes.then(async () => {
      const temporary = this.file + '.tmp-' + randomUUID();
      try {
        await mkdir(dirname(this.file), { recursive: true });
        await writeFile(temporary, text, { flag: 'wx' });
        await rename(temporary, this.file);
      } catch { await unlink(temporary).catch(() => {}); throw storageError(); }
    });
    this.writes = write.catch(() => {});
    return write;
  }
  assertIdle(id) {
    if (this.closed) throw new FamilySongError('FAMILY_BATCH_CLOSED', '模块正在关闭，请重新打开后再试。');
    if (this.loadError) throw this.loadError;
    if (this.running || this.changing) throw new FamilySongError('FAMILY_BATCH_RUNNING', '已有批量任务正在执行或保存，请查看当前进度。');
    if (arguments.length && (!this.document || typeof id !== 'string' || id !== this.document.id)) throw new FamilySongError('FAMILY_BATCH_CHANGED', '批量任务已变更，请刷新进度后再操作。');
  }
  start({ ids, mode, voice = '' } = {}) {
    this.assertIdle();
    if (this.status()?.needsDecision) throw new FamilySongError('FAMILY_BATCH_UNFINISHED', '请先继续、重试或结束上一批任务，再开始新任务。');
    if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) ||
        !['original', 'cover'].includes(mode) || typeof voice !== 'string') {
      throw new FamilySongError('FAMILY_BATCH_INVALID', '请选择歌曲、生成方式和音色后再开始批量任务。');
    }
    const byId = new Map(this.service.library.status().entries.map(entry => [entry.id, entry]));
    const scheduled = new Set();
    const items = ids.map(id => {
      const entry = byId.get(id) || { title: '找不到的歌曲', available: false };
      const pitch = mode === 'cover' ? (entry.pitch ?? 0) : 0;
      const sourceId = String(entry.sourceId || '');
      const key = sourceId + ':' + pitch;
      const message = entry.available === false ? '歌曲不可用'
        : entry.mode === 'local' && mode === 'original' ? '已有本地音频'
        : !/^\d{1,20}$/.test(sourceId) ? '没有可用于生成的网易云版本'
        : voice.startsWith('local:') && mode === 'cover' && pitch !== 0 ? '本地整曲音色仅支持原调，请先切换到原调版本'
        : scheduled.has(key) ? '本批已有相同目标版本' : '';
      if (!message) scheduled.add(key);
      return { itemId: randomUUID(), id, sourceId, title: entry.title, pitch, state: message ? 'skipped' : 'pending', message };
    });
    const document = { schema: 1, id: randomUUID(), mode, voice: mode === 'original' ? '' : voice, dismissed: false, items };
    if (!valid(document)) throw new FamilySongError('FAMILY_BATCH_INVALID', '歌曲版本参数不可用，请刷新后再试。');
    return this.launch(document, items.filter(remaining).map(item => item.itemId));
  }
  resume(id) {
    this.assertIdle(id);
    if (!this.status()?.canResume) throw new FamilySongError('FAMILY_BATCH_EMPTY', '没有待继续的歌曲。');
    return this.launch(structuredClone(this.document), this.document.items.filter(remaining).map(item => item.itemId));
  }
  retryFailed(id, itemId) {
    this.assertIdle(id);
    if (!this.status()?.canRetry) throw new FamilySongError('FAMILY_BATCH_EMPTY', '没有可重试的失败歌曲。');
    const document = structuredClone(this.document);
    const selected = document.items.filter(item => item.state === 'failed' && (itemId === undefined || item.itemId === itemId));
    if (!selected.length) throw new FamilySongError('FAMILY_BATCH_CHANGED', '所选失败歌曲已变更，请刷新后再试。');
    for (const item of selected) { item.state = 'pending'; item.message = ''; }
    return this.launch(document, selected.map(item => item.itemId));
  }
  async launch(document, selected) {
    this.changing = true;
    try {
      await this.persist(document);
      this.document = document; this.error = null; this.stopping = false;
      if (!this.closed) { this.running = true; this.pending = this.run(selected); }
      return this.status();
    } catch { this.error = storageError(); throw this.error; }
    finally { this.changing = false; }
  }
  stop(id) {
    if (!this.document || id !== this.document.id) throw new FamilySongError('FAMILY_BATCH_CHANGED', '批量任务已变更，请刷新进度后再操作。');
    if (this.running) this.stopping = true;
    return this.status();
  }
  async dismiss(id) {
    this.assertIdle(id); this.changing = true;
    const next = structuredClone(this.document); next.dismissed = true;
    for (const item of next.items) if (remaining(item)) { item.state = 'cancelled'; item.message = '已结束本批，未继续生成'; }
    try { await this.persist(next); this.document = next; this.error = null; return this.status(); }
    catch { this.error = storageError(); throw this.error; }
    finally { this.changing = false; }
  }
  async close() {
    this.closed = true; this.stopping = true;
    // Drain only record writes. A submitted renderer may finish separately.
    await this.writes;
  }
  async run(selected) {
    const selectedIds = new Set(selected);
    try {
      for (const item of this.document.items) {
        if (this.closed || this.stopping) break;
        if (!selectedIds.has(item.itemId)) continue;
        item.state = 'running'; this.current = item.title;
        await this.persist();
        if (this.closed || this.stopping) break;
        try {
          await this.service.select(item.sourceId);
          if (this.closed || this.stopping) break;
          const job = await this.service.library.request(item.sourceId, { pitch: item.pitch, mode: this.document.mode, voice: this.document.voice });
          if (job.reused && job.state === 'ready') { item.state = 'skipped'; item.message = '目标版本已存在'; }
          else { await this.service.library.wait(job.id); if (this.closed) return; item.state = 'succeeded'; item.message = ''; }
        } catch (error) {
          if (this.closed) return;
          item.state = 'failed'; item.message = songFailure(error).message;
        }
        if (this.closed) return;
        await this.persist();
      }
    } catch { this.error = storageError(); }
    finally {
      this.running = false; this.current = '';
      if (!this.closed) {
        for (const item of this.document.items) if (item.state === 'running') item.state = 'pending';
        if (!this.error) { try { await this.persist(); } catch { this.error = storageError(); } }
      }
    }
  }
}
