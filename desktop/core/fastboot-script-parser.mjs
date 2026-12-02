// A deliberately closed BAT reader, not a command interpreter. Nothing in this
// module opens files, expands the environment, invokes a shell or runs fastboot.
// Callers MUST reject the whole plan when diagnostics contains any error.
const MAX_TEXT = 1024 * 1024;
const MAX_LINES = 10000;
const MAX_LINE = 16384;
const PARTITION = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const FASTBOOT = 'fastboot(?:\\.exe)?(?:[ \\t]+%\\*)?';
const EXIT_FAILURE = /^@?exit(?:\s+\/b)?\s+1$/i;
const UNSAFE = /[&|<>^!`\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

function unquote(value) {
  return value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
}

function echoOnly(line) {
  if (!/^@?echo(?:\s|\.|$)/i.test(line) || UNSAFE.test(line) || /[()%]/.test(line)) return false;
  return (line.match(/"/g)?.length ?? 0) % 2 === 0;
}

// Only a failure-only diagnostic followed by a nonzero exit can be discarded.
// A generic `|| anything` must never be treated as a harmless script suffix.
function failureTail(tail, allowMessageOnly = false) {
  const match = /^\|\|\s*(.+)$/.exec(tail);
  if (!match) return null;
  const body = match[1].trim();
  if (EXIT_FAILURE.test(body)) return 'exit';
  const echoExit = /^(.*?)\s*&&\s*(@?exit(?:\s+\/b)?\s+1)$/i.exec(body);
  if (echoExit && echoOnly(echoExit[1].trim())) return 'exit';
  if (allowMessageOnly && echoOnly(body)) return 'message';
  return null;
}

function failureBlock(lines, start) {
  let exitSeen = false;
  for (let index = start; index < lines.length && index < start + 12; index++) {
    const value = lines[index].text;
    if (value === ')') return exitSeen ? index : -1;
    if (EXIT_FAILURE.test(value)) { exitSeen = true; continue; }
    if (echoOnly(value) || /^@?pause$/i.test(value)) continue;
    return -1;
  }
  return -1;
}

function readGuard(line) {
  const expression = new RegExp(`^${FASTBOOT}\\s+getvar\\s+(product|crc)\\s+2>&1\\s*\\|\\s*findstr\\s+(/r(?:\\s+/x)?|/x\\s+/r)\\s+/c:"([^"\\r\\n]+)"(?:\\s+(.*))?$`, 'i');
  const match = expression.exec(line);
  if (!match) return null;
  const kind = match[1].toLowerCase(), pattern = match[3], exactLine = /\/x/i.test(match[2]);
  // Only one literal device value is understood. Regex alternatives, dot/star
  // device wildcards and environment substitution remain unsupported.
  const product = /^(\^)?product: \*([A-Za-z0-9_-]+)(\$)?$/.exec(pattern);
  const crc = /^(\^)?crc: \*([01])(\$)?$/.exec(pattern);
  const literal = kind === 'product' ? product : crc;
  if (!literal || (!literal[1] && !exactLine)) return {invalid: true};
  return {kind, value: literal[2], tail: match[4]?.trim() ?? '', exact: exactLine || !!literal[3]};
}

function antiSource(line) {
  const constant = /^set\s+(?:"CURRENT_ANTI_VER=(0|[1-9]\d*)"|CURRENT_ANTI_VER=(0|[1-9]\d*))$/i.exec(line);
  if (constant) {
    const maximum = Number(constant[1] ?? constant[2]);
    return Number.isSafeInteger(maximum) ? {maximum} : {invalid: true};
  }
  const external = /^if\s+exist\s+("[^"\r\n]+"|\S+)\s+\(for\s+\/f\s+"delims=="\s+%%([A-Za-z])\s+in\s+\(([^()"\s]+)\)\s+do\s+\(set\s+CURRENT_ANTI_VER=%%([A-Za-z])\)\)$/i.exec(line);
  if (!external) return null;
  const versionFile = unquote(external[1]);
  if (external[2] !== external[4] || versionFile !== external[3] || !/^%~dp0[\\/]?images[\\/]anti_version\.txt$/i.test(versionFile)) return {invalid: true};
  return {maximum: null, versionFile};
}

function antiQuery(line) {
  const expression = new RegExp(`^for\\s+/f\\s+"tokens=2 delims=: "\\s+%%([A-Za-z])\\s+in\\s+\\('(${FASTBOOT})\\s+getvar\\s+anti\\s+2\\^>\\^&1\\s+\\^\\|\\s+findstr\\s+/r\\s+/c:"\\^?anti:"'\\)\\s+do\\s+(?:\\(set\\s+version=%%([A-Za-z])\\)|set\\s+version=%%([A-Za-z]))$`, 'i');
  const match = expression.exec(line);
  return !!match && match[1] === (match[3] ?? match[4]);
}

function readAnti(lines, start) {
  const source = antiSource(lines[start].text);
  if (!source || source.invalid) return source?.invalid ? {invalid: true} : null;
  let index = start + 1;
  const fallbacks = [];
  if (/^if\s+\[%CURRENT_ANTI_VER%\]\s+EQU\s+\[\]\s+set\s+CURRENT_ANTI_VER=(?:0|[1-9]\d*)$/i.test(lines[index]?.text ?? '')) fallbacks.push(lines[index++].line);
  if (!antiQuery(lines[index]?.text ?? '')) return {invalid: true};
  index++;
  if (/^if\s+\[%version%\]\s+EQU\s+\[\]\s+set\s+version=0$/i.test(lines[index]?.text ?? '')) fallbacks.push(lines[index++].line);
  const greater = /^if\s+%version%\s+GTR\s+%CURRENT_ANTI_VER%\s+(.+)$/i.exec(lines[index]?.text ?? '');
  if (greater) {
    if (EXIT_FAILURE.test(greater[1])) return {...source, end: index, fallbacks};
    if (greater[1] === '(') {
      const end = failureBlock(lines, index + 1);
      if (end !== -1) return {...source, end, fallbacks};
    }
    return {invalid: true};
  }
  // Recognize the complete legacy Xiaomi anti-check idiom as a single guard.
  // Its defaults are recorded for visibility, never used as device/file facts.
  if (!/^set\s+anticheck="antirollback check pass"$/i.test(lines[index]?.text ?? '')) return {invalid: true};
  if (!/^if\s+%version%\s+GTR\s+%CURRENT_ANTI_VER%\s+set\s+anticheck="Current device antirollback version is greater than this (?:package|pakcage)"$/i.test(lines[index + 1]?.text ?? '')) return {invalid: true};
  const final = /^echo\s+%anticheck%\s*\|\s*findstr\s+\/r\s+\/c:"pass"\s+(.+)$/i.exec(lines[index + 2]?.text ?? '');
  if (!final || failureTail(final[1]) !== 'exit') return {invalid: true};
  return {...source, end: index + 2, fallbacks};
}

function tokens(line) {
  if (UNSAFE.test(line) || /[()]/.test(line)) throw new Error('命令包含不支持的控制符、转义或重定向');
  const result = [];
  for (let index = 0; index < line.length;) {
    while (/\s/.test(line[index] ?? '') && index < line.length) index++;
    if (index === line.length) break;
    if (line[index] === '"') {
      const end = line.indexOf('"', index + 1);
      if (end === -1 || (end + 1 < line.length && !/\s/.test(line[end + 1]))) throw new Error('引号未闭合或使用了不支持的混合引号参数');
      result.push(line.slice(index + 1, end));
      index = end + 1;
    } else {
      let end = index;
      while (end < line.length && !/\s/.test(line[end])) end++;
      const token = line.slice(index, end);
      if (token.includes('"')) throw new Error('只支持完整参数外层的双引号');
      result.push(token);
      index = end;
    }
  }
  return result;
}

function imageArgument(value) {
  if (!value || value.startsWith('-')) throw new Error('镜像路径不能为空或被解释为命令选项');
  const literal = value.replace(/^%~dp0/i, '');
  if (!literal || /[%!*?]/.test(literal)) throw new Error('镜像路径仅支持字面量或 %~dp0 前缀，不支持变量和通配符');
  return value;
}

function commandStep(text, line) {
  const args = tokens(text);
  if (!/^fastboot(?:\.exe)?$/i.test(args.shift() ?? '')) throw new Error('仅支持直接调用 fastboot 或 fastboot.exe');
  if (args[0] === '%*') args.shift();
  const action = args.shift()?.toLowerCase();
  const base = {id: `line-${line}`, line};
  const partition = () => {
    if (!PARTITION.test(args[0] ?? '')) throw new Error('分区名不是受支持的字面名称；不支持选项、变量或物理磁盘编号');
    return args[0];
  };
  if (action === 'flash' && args.length === 2) return {...base, action, partition: partition(), imagePath: imageArgument(args[1])};
  if (action === 'erase' && args.length === 1) return {...base, action, partition: partition()};
  if (['set_active', 'set-active'].includes(action) && args.length === 1 && ['a', 'b'].includes(args[0])) return {...base, action: 'set-active', slot: args[0]};
  if (action === 'reboot' && args.length === 0) return {...base, action, target: 'system'};
  if (action === 'reboot' && args.length === 1 && ['bootloader', 'fastboot', 'recovery'].includes(args[0])) return {...base, action, target: args[0] === 'fastboot' ? 'fastbootd' : args[0]};
  if (action === 'reboot-bootloader' && args.length === 0) return {...base, action: 'reboot', target: 'bootloader'};
  if (action === 'oem' && args.length === 1 && ['lock', 'unlock', 'cdms'].includes(args[0])) return {...base, action, operation: args[0]};
  if (action === 'flashing' && args.length === 1 && ['lock', 'unlock', 'lock_critical', 'unlock_critical'].includes(args[0])) return {...base, action, operation: args[0]};
  throw new Error('Fastboot 命令、选项或参数数量不在已识别白名单内');
}

/**
 * Parse the supported, straight-line subset of Windows fastboot BAT syntax.
 * Source line numbers and operation order (including repetitions) are retained.
 * `checks` are requirements, NOT results. Product values require exact equality;
 * anti/CRC unknown values must block. An external anti versionFile is resolved,
 * bounded, read and hashed by the caller; no script fallback is authoritative.
 */
export function parseFastbootScript(text) {
  const result = {steps: [], checks: [], diagnostics: []};
  const issue = (severity, code, line, message) => result.diagnostics.push({severity, code, line, message});
  if (typeof text !== 'string' || text.length > MAX_TEXT) {
    issue('error', 'SCRIPT_INPUT_INVALID', 0, '脚本必须是长度不超过 1 MiB 的文本');
    return result;
  }
  const raw = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  if (raw.length > MAX_LINES) { issue('error', 'SCRIPT_TOO_MANY_LINES', 0, '脚本行数超过 10000'); return result; }
  const lines = [];
  for (let index = 0; index < raw.length; index++) {
    const text = raw[index].trim().replace(/^@(?=\S)/, '');
    if (raw[index].length > MAX_LINE || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(raw[index])) {
      issue('error', 'SCRIPT_LINE_INVALID', index + 1, '脚本行过长或包含控制字符'); continue;
    }
    if (!text || /^echo\s+(?:off|on)$/i.test(text)) continue;
    if (/^(?:rem(?:\s|$)|::)/i.test(text)) {
      if (/[&|<>^]/.test(text)) issue('error', 'COMMENT_CONTROL_UNSUPPORTED', index + 1, '注释含可能改变命令边界的控制符，不能安全忽略');
      continue;
    }
    lines.push({text, line: index + 1});
  }
  const pendingMessages = new Map();
  const addCheck = (check, line) => {
    const previous = result.checks.find(item => item.kind === check.kind);
    if (previous && JSON.stringify(previous) !== JSON.stringify(check)) issue('error', 'CHECK_CONFLICT', line, `脚本中的 ${check.kind} 检查互相冲突，不能猜测条件分支`);
    else if (!previous) result.checks.push(check);
  };
  let placeholderReported = false;
  for (let index = 0; index < lines.length; index++) {
    const {text, line} = lines[index];
    const anti = readAnti(lines, index);
    if (anti) {
      if (anti.invalid) { issue('error', 'ANTI_GUARD_UNSUPPORTED', line, '回滚版本检查不是完整的已支持模板，已阻断导入'); continue; }
      addCheck({kind: 'anti', maximum: anti.maximum, ...(anti.versionFile ? {versionFile: anti.versionFile} : {})}, line);
      if (anti.maximum !== null) result.variables = {...result.variables, CURRENT_ANTI_VER: anti.maximum};
      for (const fallbackLine of anti.fallbacks) issue('warning', 'ANTI_FALLBACK_NOT_USED', fallbackLine, '原脚本的缺失值默认值不作为校验依据；版本文件缺失或设备 anti 未知时必须停止');
      issue('info', 'ANTI_GUARD_PARSED', line, '回滚条件已转换为设备 anti 不得高于包版本的前置检查');
      index = anti.end;
      continue;
    }
    const guard = readGuard(text);
    if (guard) {
      if (guard.invalid) { issue('error', 'READ_GUARD_PATTERN_UNSUPPORTED', line, '只支持锚定字段和单个字面产品号/CRC 值，不支持任意正则条件'); continue; }
      let policy = failureTail(guard.tail, true);
      if (!guard.tail) {
        const next = lines[index + 1]?.text;
        const immediate = /^if\s+errorlevel\s+1\s+(.+)$/i.exec(next ?? '');
        if (immediate && EXIT_FAILURE.test(immediate[1])) { policy = 'exit'; index++; }
        else if (immediate?.[1] === '(') {
          const end = failureBlock(lines, index + 2);
          if (end !== -1) { policy = 'exit'; index = end; }
        }
      }
      if (!policy) { issue('error', 'READ_GUARD_FAILURE_UNSUPPORTED', line, '设备条件检查必须紧接已识别的失败退出逻辑'); continue; }
      const key = `${guard.kind}:${guard.value}`;
      if (policy === 'message') { pendingMessages.set(key, line); continue; }
      pendingMessages.delete(key);
      addCheck({kind: guard.kind, value: guard.value}, line);
      if (!guard.exact) issue('warning', 'EXACT_VALUE_REQUIRED', line, '原 findstr 使用前缀匹配；导入计划改为完整值相等检查，不接受产品号或 CRC 前缀');
      continue;
    }
    if (echoOnly(text) || /^pause$/i.test(text)) continue;
    if (!/^fastboot(?:\.exe)?(?:\s|$)/i.test(text)) {
      issue('error', 'SCRIPT_COMMAND_UNSUPPORTED', line, '未知命令或控制流程不能被忽略；只支持已识别的 Fastboot 命令和完整检查模板');
      continue;
    }
    try {
      let command = text;
      const suffix = text.indexOf('||');
      if (suffix !== -1) {
        if (failureTail(text.slice(suffix)) !== 'exit') throw new Error('命令尾部只能是已识别的失败提示和非零退出，不能包含其它执行逻辑');
        command = text.slice(0, suffix).trim();
      }
      const step = commandStep(command, line);
      if (/%\*/.test(command) && !placeholderReported) {
        issue('info', 'CALLER_ARGUMENTS_NOT_EXPANDED', line, '%* 不展开为脚本参数；实际操作必须绑定应用确认的单个设备');
        placeholderReported = true;
      }
      result.steps.push(step);
      if (step.action === 'flash' && /^(?:sparse)?crclist$/i.test(step.partition)) addCheck({kind: 'crc', value: '1'}, line);
    } catch (error) { issue('error', 'FASTBOOT_COMMAND_UNSUPPORTED', line, error.message); }
  }
  for (const line of pendingMessages.values()) issue('error', 'READ_GUARD_NO_EXIT', line, '发现仅打印错误的设备检查，却没有匹配的失败退出检查');
  if (!result.steps.length) issue('error', 'SCRIPT_NO_STEPS', 0, '脚本未包含可审查的 Fastboot 操作');
  return result;
}
