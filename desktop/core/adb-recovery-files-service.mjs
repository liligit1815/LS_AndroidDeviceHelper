import path from 'node:path';
import {lstat, realpath, open} from 'node:fs/promises';
import {shellQuote, requireDeviceFilename} from './adb-files-service.mjs';

const PREFIX = 'LSADH_RECOVERY_FILES_V1';
const IDENTITY_FIELDS = ['deviceSerial', 'bootSerial', 'bootId', 'productDevice', 'fingerprint'];
const NOTICE = '仅将 ZIP 传入 Recovery 的 /sdcard；未安装、刷写或验证 ZIP 的设备兼容性。';
function problem(code, message) { return Object.assign(new Error(message), {code}); }
function serialValue(serial) {
  if (typeof serial !== 'string' || !/^[A-Za-z0-9_.:[\]-]{1,128}$/.test(serial) || serial.startsWith('-')) throw problem('ADB_RECOVERY_FILES_INPUT', '必须明确指定有效的 ADB 目标序列号');
  return serial;
}
function aborted(signal) { if (signal?.aborted) throw problem('ADB_RECOVERY_FILES_CANCELLED', 'ZIP 传输已取消'); }
function sameIdentity(left, right) { return IDENTITY_FIELDS.every(key => left[key] === right[key]) && left.serial === right.serial; }
function localIdentity(info) { return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':'); }

// Fixed read-only script. No root transition, sideload, package installation, or device writes.
export function buildRecoveryFilesIdentityScript() {
  return [
    'set -e',
    'boot=$(cat /proc/sys/kernel/random/boot_id)',
    'device_serial=$(getprop ro.serialno)',
    'boot_serial=$(getprop ro.boot.serialno)',
    'product=$(getprop ro.product.device)',
    'fingerprint=$(getprop ro.build.fingerprint)',
    `printf '${PREFIX}\\0%s\\0%s\\0%s\\0%s\\0%s\\0E\\0' "$device_serial" "$boot_serial" "$boot" "$product" "$fingerprint"`,
  ].join('\n');
}

export function parseRecoveryFilesIdentity(output, serial) {
  serialValue(serial);
  if (typeof output !== 'string' || Buffer.byteLength(output) > 8192) throw problem('ADB_RECOVERY_FILES_IDENTITY_INVALID', 'Recovery 身份响应无效');
  const values = output.split('\0');
  if (values.length !== 8 || values[0] !== PREFIX || values[6] !== 'E' || values[7] !== '') throw problem('ADB_RECOVERY_FILES_IDENTITY_INVALID', 'Recovery 身份响应不完整');
  const identity = {serial, accessMode: 'recovery'};
  for (let index = 0; index < IDENTITY_FIELDS.length; index++) {
    const value = values[index + 1];
    if (value.length > 1024 || /[\x00-\x1f\x7f]/.test(value)) throw problem('ADB_RECOVERY_FILES_IDENTITY_INVALID', 'Recovery 身份字段无效');
    identity[IDENTITY_FIELDS[index]] = value;
  }
  if ((!identity.deviceSerial && !identity.bootSerial) || !identity.productDevice || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(identity.bootId)) throw problem('ADB_RECOVERY_FILES_IDENTITY_INVALID', 'Recovery 未提供硬件序列号、产品标识或有效启动标识');
  return identity;
}

async function zipInput(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input) || /[\x00-\x1f]/.test(input) || path.extname(input).toLowerCase() !== '.zip') throw problem('ADB_RECOVERY_FILES_INPUT', '只接受明确选择的本地 .zip 文件');
  requireDeviceFilename(path.basename(input));
  const info = await lstat(input);
  if (!info.isFile() || info.isSymbolicLink() || !Number.isSafeInteger(info.size) || info.size < 4) throw problem('ADB_RECOVERY_FILES_INPUT', 'ZIP 必须为可读取的普通文件');
  const resolved = await realpath(input), handle = await open(resolved, 'r');
  try {
    const current = await handle.stat(), bytes = Buffer.alloc(4);
    if (localIdentity(current) !== localIdentity(info)) throw problem('ADB_RECOVERY_FILES_SOURCE_CHANGED', 'ZIP 在检查期间发生变化');
    await handle.read(bytes, 0, 4, 0);
    if (!['504b0304', '504b0506', '504b0708'].includes(bytes.toString('hex'))) throw problem('ADB_RECOVERY_FILES_INPUT', '文件没有可识别的 ZIP 起始标记');
  } finally { await handle.close(); }
  return {path: resolved, originalPath: input, snapshot: localIdentity(info)};
}

export class AdbRecoveryFilesService {
  constructor({adb, files}) {
    if (typeof adb?.execute !== 'function' || typeof adb?.listDevices !== 'function' || typeof files?.push !== 'function') throw new Error('Recovery ZIP 服务缺少 ADB 或文件传输服务');
    if (files.adb !== adb) throw new Error('Recovery ZIP 服务必须复用同一 ADB 实例的文件传输服务');
    this.adb = adb; this.files = files; this.active = new Set();
  }

  async requireRecovery(serial, signal) {
    aborted(signal);
    const discovery = await this.adb.listDevices({timeoutMs: 15_000});
    aborted(signal);
    const matches = discovery?.devices?.filter(device => device.serial === serial);
    if (discovery?.conflict || !Array.isArray(matches) || matches.length !== 1 || matches[0].state !== 'recovery') throw problem('ADB_RECOVERY_FILES_RECOVERY_REQUIRED', '目标未被唯一确认为 Recovery ADB，已停止传输');
  }

  async readIdentity(serial, signal) {
    serialValue(serial);
    await this.requireRecovery(serial, signal);
    const result = await this.adb.execute(['-s', serial, 'shell', `sh -c ${shellQuote(buildRecoveryFilesIdentityScript())}`], {timeoutMs: 15_000, signal});
    if (result?.exitCode !== 0) throw problem('ADB_RECOVERY_FILES_IDENTITY_INVALID', 'Recovery 身份读取未成功结束');
    const identity = parseRecoveryFilesIdentity(result.stdout, serial);
    await this.requireRecovery(serial, signal);
    return identity;
  }

  async push({serial, files, signal, onProgress}) {
    serialValue(serial);
    if (!Array.isArray(files) || !files.length || files.length > 1000) throw problem('ADB_RECOVERY_FILES_INPUT', '请选择 1–1000 个 ZIP 文件');
    if (this.active.has(serial)) throw problem('ADB_RECOVERY_FILES_BUSY', '此 Recovery 设备已有 ZIP 传输任务');
    this.active.add(serial);
    const results = []; let identity, blocked, stopped;
    const response = () => ({serial, accessMode: 'recovery', directory: '/sdcard', operation: 'transfer-only', installed: false, identity, results, cancelled: Boolean(signal?.aborted), ...(stopped ? {stopped} : {}), notice: NOTICE});
    try {
      if (signal?.aborted) return response();
      // Validate the entire selection before any ADB access.
      const selected = [];
      for (const input of files) { aborted(signal); selected.push(await zipInput(input)); }
      identity = await this.readIdentity(serial, signal);
      const verify = async context => {
        if (blocked) throw blocked;
        try {
          if (context.serial !== serial) throw problem('ADB_RECOVERY_FILES_IDENTITY_CHANGED', '传输目标序列号发生变化');
          const current = await this.readIdentity(serial, signal);
          if (!sameIdentity(identity, current)) throw problem('ADB_RECOVERY_FILES_IDENTITY_CHANGED', 'Recovery 启动或硬件身份发生变化，后续操作已停止');
        } catch (error) { blocked = error; throw error; }
      };
      for (const source of selected) {
        if (signal?.aborted || blocked) break;
        let outcome;
        try {
          const sourceCheck = async () => {
            const info = await lstat(source.originalPath);
            if (!info.isFile() || info.isSymbolicLink() || await realpath(source.originalPath) !== source.path || localIdentity(info) !== source.snapshot) throw problem('ADB_RECOVERY_FILES_SOURCE_CHANGED', '选定的 ZIP 已变化，请重新选择');
          };
          await sourceCheck();
          await verify({serial});
          outcome = await this.files.push({serial, directory: '/sdcard', files: [source.path], decision: 'rename', signal,
            beforeDeviceOperation: async context => { await verify(context); if (context.stage !== 'cleanup') await sourceCheck(); },
            afterDeviceOperation: async context => { await verify(context); if (context.stage !== 'cleanup') await sourceCheck(); },
          });
          if (!Array.isArray(outcome?.results) || outcome.results.length > 1 || !outcome.results.length && !signal?.aborted) throw problem('ADB_RECOVERY_FILES_TRANSFER_INVALID', '文件传输服务返回了无效结果');
          results.push(...outcome.results);
          if (!blocked && !signal?.aborted) {
            try { await verify({serial}); }
            catch (error) {
              const last = results.at(-1);
              if (last?.status === 'success') Object.assign(last, {status: 'failed', transferCompleted: true, identityVerified: false, code: error.code, message: error.message});
              throw error;
            }
          }
          if (blocked) throw blocked;
          const failed = outcome.results.find(result => result.status === 'failed' || result.status === 'cancelled');
          if (failed) { stopped = {code: failed.code || 'ADB_RECOVERY_FILES_TRANSFER_FAILED', message: failed.message || '文件传输未完成'}; break; }
        } catch (error) {
          if (!outcome?.results?.length) results.push({source: source.path, status: signal?.aborted ? 'cancelled' : 'failed', code: error.code || 'ADB_RECOVERY_FILES_TRANSFER_FAILED', message: error.message});
          stopped = {code: error.code || 'ADB_RECOVERY_FILES_TRANSFER_FAILED', message: error.message}; break;
        }
        try { onProgress?.({completed: results.length, total: selected.length}); } catch { /* A progress listener cannot change transfer results. */ }
      }
      if (signal?.aborted) stopped = {code: 'ADB_RECOVERY_FILES_CANCELLED', message: 'ZIP 传输已取消；保留已完成结果'};
      if (stopped || blocked) {
        for (const source of selected.slice(results.length)) results.push({source: source.path, status: 'skipped', code: 'ADB_RECOVERY_FILES_NOT_STARTED', message: '此前操作已停止，此 ZIP 未开始传输'});
      }
      try { onProgress?.({completed: results.filter(item => item.status !== 'skipped').length, total: selected.length}); } catch { /* See above. */ }
      return response();
    } catch (error) {
      if (signal?.aborted) { stopped = {code: 'ADB_RECOVERY_FILES_CANCELLED', message: 'ZIP 传输已取消'}; return response(); }
      throw error;
    } finally { this.active.delete(serial); }
  }
}
