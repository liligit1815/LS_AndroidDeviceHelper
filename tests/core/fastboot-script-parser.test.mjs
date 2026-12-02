import test from 'node:test';
import assert from 'node:assert/strict';
import {parseFastbootScript} from '../../desktop/core/fastboot-script-parser.mjs';

const flash = String.raw`fastboot %* flash boot_a %~dp0images\boot.img`;
const antiRead = String.raw`for /f "tokens=2 delims=: " %%i in ('fastboot %* getvar anti 2^>^&1 ^| findstr /r /c:"anti:"') do (set version=%%i)`;
const antiFile = String.raw`if exist %~dp0images\anti_version.txt (for /f "delims==" %%a in (%~dp0images\anti_version.txt) do (set CURRENT_ANTI_VER=%%a))`;
const product = (value, tail = '|| exit /B 1') => `fastboot %* getvar product 2>&1 | findstr /r /c:"^product: *${value}" ${tail}`.trim();
const errors = result => result.diagnostics.filter(issue => issue.severity === 'error');
const valid = text => {
  const result = parseFastbootScript(text);
  assert.deepEqual(errors(result), [], JSON.stringify(result.diagnostics));
  return result;
};
const invalid = (text, code) => {
  const result = parseFastbootScript(text);
  assert.ok(errors(result).length > 0, `Unexpectedly accepted: ${JSON.stringify(text)}`);
  if (code) assert.ok(errors(result).some(issue => issue.code === code), JSON.stringify(result.diagnostics));
  return result;
};
const antiBlock = source => [source, antiRead, 'if [%version%] EQU [] set version=0', 'if %version% GTR %CURRENT_ANTI_VER% (', '@echo Rollback denied', 'exit /B 1', ')', flash].join('\n');

test('source lines, quoted paths, duplicate operations and batch ordering survive parsing', () => {
  const result = valid('\uFEFF@echo off\r\nrem offline plan\r\n\r\n' + String.raw`fastboot %* erase boot_a
fastboot.exe %* flash boot_a "%~dp0images\boot image.img" || @echo "Write failed" && exit /B 1
fastboot flash boot_a images/second.img
fastboot set_active b
fastboot oem cdms
fastboot flashing lock_critical
fastboot reboot
pause`);
  assert.deepEqual(result.steps, [
    {id:'line-4',line:4,action:'erase',partition:'boot_a'},
    {id:'line-5',line:5,action:'flash',partition:'boot_a',imagePath:String.raw`%~dp0images\boot image.img`},
    {id:'line-6',line:6,action:'flash',partition:'boot_a',imagePath:'images/second.img'},
    {id:'line-7',line:7,action:'set-active',slot:'b'},
    {id:'line-8',line:8,action:'oem',operation:'cdms'},
    {id:'line-9',line:9,action:'flashing',operation:'lock_critical'},
    {id:'line-10',line:10,action:'reboot',target:'system'},
  ]);
  assert.equal(result.diagnostics.filter(issue=>issue.code==='CALLER_ARGUMENTS_NOT_EXPANDED').length,1);
});

test('slot suffixes are literal and are never deduplicated, expanded or silently rewritten', () => {
  const result = valid(['fastboot flash modem_ab images/modem.img','fastboot flash modem_a images/modem.img','fastboot flash modem_ab images/modem.img'].join('\n'));
  assert.deepEqual(result.steps.map(step=>step.partition),['modem_ab','modem_a','modem_ab']);
});

test('only the closed set of OEM, flashing and reboot post-actions is represented', () => {
  const commands = ['oem lock','oem unlock','oem cdms','flashing lock','flashing unlock','flashing lock_critical','flashing unlock_critical','reboot','reboot bootloader','reboot fastboot','reboot recovery','reboot-bootloader','set-active a'];
  const result = valid(commands.map(command=>`@fastboot.exe ${command}`).join('\n'));
  assert.equal(result.steps.length,commands.length);
  assert.equal(result.steps[9].target,'fastbootd');
  assert.deepEqual(result.steps.at(-2),{id:'line-12',line:12,action:'reboot',target:'bootloader'});
  assert.deepEqual(result.steps.at(-1),{id:'line-13',line:13,action:'set-active',slot:'a'});
  for (const command of ['oem format','oem lock extra','flashing get_unlock_ability','reboot edl','set_active _a','set_active current','--set-active=a','-w','format userdata','boot boot.img','update rom.zip','devices','getvar all']) invalid(`fastboot ${command}`);
});

test('paired literal product guards become one exact comparison and expose stricter semantics', () => {
  const result = valid([product('violet','|| echo Wrong device'),product('violet'),flash].join('\n'));
  assert.deepEqual(result.checks,[{kind:'product',value:'violet'}]);
  assert.ok(result.diagnostics.some(issue=>issue.code==='EXACT_VALUE_REQUIRED'));
  invalid([product('violet','|| echo Wrong device'),flash].join('\n'),'READ_GUARD_NO_EXIT');
  invalid([product('violet'),product('other'),flash].join('\n'),'CHECK_CONFLICT');
});

test('anchored /x guards and explicit stop-on-error tails do not need a second query', () => {
  for (const expression of [
    'fastboot getvar product 2>&1 | findstr /r /x /c:"product: *test_1$" || exit /B 1',
    'fastboot getvar product 2>&1 | findstr /x /r /c:"product: *test_1" || exit 1',
    'fastboot getvar product 2>&1 | findstr /r /c:"^product: *test_1$" || @echo "Wrong device" && exit /B 1',
  ]) {
    const result = valid(`${expression}\n${flash}`);
    assert.deepEqual(result.checks,[{kind:'product',value:'test_1'}]);
    assert.ok(!result.diagnostics.some(issue=>issue.code==='EXACT_VALUE_REQUIRED'));
  }
});

test('read-only guards accept only adjacent errorlevel-1 exits with inert failure bodies', () => {
  const result = valid([product('violet',''),'if errorlevel 1 (','echo Wrong device','pause','exit /B 1',')',flash].join('\n'));
  assert.deepEqual(result.checks,[{kind:'product',value:'violet'}]);
  valid([product('violet',''),'if errorlevel 1 exit /B 1',flash].join('\n'));
  invalid([product('violet',''),'echo intervening command','if errorlevel 1 exit /B 1',flash].join('\n'));
  invalid([product('violet',''),'if errorlevel 1 (','fastboot erase userdata','exit /B 1',')',flash].join('\n'));
  invalid([product('violet',''),'if errorlevel 1 (','echo warning only',')',flash].join('\n'));
});

test('product guards never interpret regex device alternatives, dynamic values, or arbitrary pipes', () => {
  for (const pattern of ['^product: *vio.*','^product: *violet|other','^product: *%product%','product: *violet','^product: *violet.*$','^product: *[a-z]+','^product: *violet other','^product: *foo.bar']) invalid(`${product('violet').replace('^product: *violet',pattern)}\n${flash}`);
  for (const command of [
    'fastboot getvar product 2>&1 | findstr /r /c:"^product: *violet" || fastboot erase userdata',
    'fastboot getvar product 2>&1 | findstr /r /c:"^product: *violet" > result.txt || exit /B 1',
    'fastboot getvar product 2>&1 | findstr /r /c:"^product: *violet" && exit /B 1',
    'fastboot getvar product 2>&1 | findstr /r /c:"^product: *violet" || exit /B 0',
  ]) invalid(`${command}\n${flash}`);
});

test('fixed anti version requires a complete query and correctly oriented numeric failure guard', () => {
  const result = valid(antiBlock('set CURRENT_ANTI_VER=4'));
  assert.deepEqual(result.checks,[{kind:'anti',maximum:4}]);
  assert.deepEqual(result.variables,{CURRENT_ANTI_VER:4});
  assert.equal(result.steps.length,1);
  assert.ok(result.diagnostics.some(issue=>issue.code==='ANTI_FALLBACK_NOT_USED'));
  valid(['set "CURRENT_ANTI_VER=0"',antiRead,'if %version% GTR %CURRENT_ANTI_VER% exit /B 1',flash].join('\n'));
  for (const change of ['LSS','GEQ','EQU','LEQ','NEQ']) invalid(antiBlock('set CURRENT_ANTI_VER=4').replace(' GTR ',` ${change} `));
  for (const version of ['-1','1.5','04','NaN','9007199254740992','%FALLBACK%']) invalid(antiBlock(`set CURRENT_ANTI_VER=${version}`));
});

test('external anti version is a bounded-file requirement, not an assumed fallback maximum', () => {
  const result = valid([antiFile,'if [%CURRENT_ANTI_VER%] EQU [] set CURRENT_ANTI_VER=1',antiRead,'if [%version%] EQU [] set version=0','if %version% GTR %CURRENT_ANTI_VER% exit /B 1',flash].join('\n'));
  assert.deepEqual(result.checks,[{kind:'anti',maximum:null,versionFile:String.raw`%~dp0images\anti_version.txt`}]);
  assert.equal(result.variables,undefined);
  assert.equal(result.diagnostics.filter(issue=>issue.code==='ANTI_FALLBACK_NOT_USED').length,2);
  const slash = antiFile.replaceAll('\\','/');
  assert.equal(valid(antiBlock(slash)).checks[0].versionFile,'%~dp0images/anti_version.txt');
});

test('complete legacy anticheck status template translates to the same strict anti bound', () => {
  const template = [antiFile,'if [%CURRENT_ANTI_VER%] EQU [] set CURRENT_ANTI_VER=1',antiRead,'if [%version%] EQU [] set version=0','set anticheck="antirollback check pass"','if %version% GTR %CURRENT_ANTI_VER% set anticheck="Current device antirollback version is greater than this pakcage"','echo %anticheck% | findstr /r /c:"pass" || @echo "Anti check failed" && exit /B 1',flash].join('\n');
  const result = valid(template);
  assert.deepEqual(result.checks,[{kind:'anti',maximum:null,versionFile:String.raw`%~dp0images\anti_version.txt`}]);
  invalid(template.replace('version is greater than this pakcage','check pass'));
  invalid(template.replace('/c:"pass"','/c:".*"'));
  invalid(template.replace('GTR','LSS'));
  invalid(template.replace('exit /B 1','exit /B 0'));
});

test('anti template rejects missing stages, loop-variable mismatch, extra commands and unrelated input files', () => {
  const original = antiBlock('set CURRENT_ANTI_VER=4');
  for (const mutated of [
    original.replace(antiRead,''),
    original.replace('exit /B 1','echo no exit'),
    original.replace('do (set version=%%i)','do (set version=%%I)'),
    original.replace('"anti:"','".*"'),
    original.replace('getvar anti','oem getvar anti'),
    original.replace('set version=0','set version=1'),
    original.replace('echo Rollback denied','fastboot erase userdata'),
    original.replace('set CURRENT_ANTI_VER=4','set CURRENT_ANTI_VER=4 & echo other'),
    antiBlock(antiFile.replace('%%a))','%%A))')),
    antiBlock(antiFile.replaceAll('anti_version.txt','other.txt')),
    antiBlock(antiFile.replaceAll('images\\','..\\')),
    antiBlock(antiFile.replace('in (%~dp0images\\anti_version.txt)','in ("%~dp0images\\anti_version.txt")')),
  ]) invalid(mutated);
});

test('CRC partitions require crc=1 and conflict with scripts claiming another value', () => {
  const result = valid('fastboot flash crclist %~dp0images/crclist.txt\nfastboot flash sparsecrclist images/sparsecrclist.txt');
  assert.deepEqual(result.checks,[{kind:'crc',value:'1'}]);
  valid('fastboot getvar crc 2>&1 | findstr /r /c:"^crc: *1$" || exit /B 1\n'+flash);
  invalid('fastboot getvar crc 2>&1 | findstr /r /c:"^crc: *0$" || exit /B 1\nfastboot flash crclist images/crclist.txt','CHECK_CONFLICT');
});

test('an executable command inserted at any internal anti-guard boundary always blocks import', () => {
  const lines = antiBlock('set CURRENT_ANTI_VER=4').split('\n');
  for (let index=1;index<7;index++) {
    for (const injection of ['set version=0','goto flash','fastboot erase userdata','powershell -Command whoami']) {
      invalid([...lines.slice(0,index),injection,...lines.slice(index)].join('\n'));
    }
  }
});

test('unrecognized conditions, labels, gotos and environment changes always block the entire plan', () => {
  for (const line of ['goto done',':done','if exist boot.img fastboot flash boot boot.img','if errorlevel 1 exit /B 1','for %%i in (*.img) do fastboot flash boot %%i','set IMAGE=boot.img','setlocal enabledelayedexpansion','call fastboot flash boot boot.img','cmd /c fastboot flash boot boot.img','exit','exit /B 0','exit /B 1','cd /d %~dp0','chcp 65001']) {
    const result = invalid(`${line}\n${flash}`,'SCRIPT_COMMAND_UNSUPPORTED');
    assert.equal(result.steps.at(-1).partition,'boot_a');
  }
});

test('fastboot targeting/options and variable interpolation cannot change the bound device or action', () => {
  for (const command of [
    'fastboot -s OTHER flash boot images/boot.img',
    'fastboot --slot=all flash boot images/boot.img',
    'fastboot --disable-verity flash vbmeta images/vbmeta.img',
    'fastboot %* %* flash boot images/boot.img',
    'fastboot flash %partition% images/boot.img',
    'fastboot flash boot %IMAGE%',
    'fastboot flash boot !IMAGE!',
    'fastboot flash boot %~dp0images/%OTHER%.img',
    'fastboot flash boot %1',
    'fastboot flash partition:0 images/gpt.bin',
    'fastboot flash -w images/boot.img',
    'fastboot flash boot -w',
    'fastboot flash boot images/*.img',
    'fastboot flash boot images/?.img',
  ]) invalid(command,'FASTBOOT_COMMAND_UNSUPPORTED');
});

test('plain and quoted parameters reject shell control, redirection, escapes and hidden continuation', () => {
  for (const command of [
    'fastboot flash boot boot.img & fastboot erase userdata',
    'fastboot flash boot boot.img && fastboot erase userdata',
    'fastboot flash boot boot.img | whoami',
    'fastboot flash boot boot.img > output.txt',
    'fastboot flash boot boot.img 2>&1',
    'fastboot flash boot boot.img < input.txt',
    'fastboot flash boot boot.img ^',
    'fastboot flash boot "images/a&b.img"',
    'fastboot flash boot "images/a|b.img"',
    'fastboot flash boot "images/a(b).img"',
    'fastboot flash boot "images/a`b.img"',
    'fastboot flash boot boot.img || @echo failure',
    'fastboot flash boot boot.img || @echo failure && exit /B 1 & fastboot erase userdata',
    'fastboot flash boot boot.img || exit /B 0',
  ]) invalid(command);
});

test('known flash failure suffixes are fully consumed without accepting extra behavior', () => {
  for (const suffix of ['|| exit /B 1','|| @echo "Write failed" && exit /B 1','|| echo Failed && exit 1']) {
    const result = valid(`${flash} ${suffix}`);
    assert.equal(result.steps[0].imagePath,String.raw`%~dp0images\boot.img`);
  }
  invalid(`${flash} || echo Failed && exit 1 && echo continue`);
});

test('Windows double quoting is exact and paths remain unresolved literal strings', () => {
  const result = valid(String.raw`fastboot flash boot "C:\Firmware Files\boot.img"`);
  assert.equal(result.steps[0].imagePath,String.raw`C:\Firmware Files\boot.img`);
  for (const value of ['"images/boot.img','images/"boot.img"','"images/boot.img"extra','""','images/boot image.img']) invalid(`fastboot flash boot ${value}`);
});

test('comments never hide metacharacter chains and an empty script has no executable plan', () => {
  valid(`:: read only comment\nrem command description\n@echo off\necho Preparing\necho.\n${flash}`);
  invalid(`rem description & fastboot erase userdata\n${flash}`,'COMMENT_CONTROL_UNSUPPORTED');
  invalid(`echo description > log.txt\n${flash}`);
  invalid('@echo off\nrem no operations\npause','SCRIPT_NO_STEPS');
});

test('input limits, malformed text and line diagnostics are explicit rather than exceptions', () => {
  for (const value of [null,{},42,Buffer.from(flash),'x'.repeat(1024*1024+1)]) invalid(value,'SCRIPT_INPUT_INVALID');
  invalid('\n'.repeat(10000),'SCRIPT_TOO_MANY_LINES');
  invalid(`echo ${'x'.repeat(16385)}\n${flash}`,'SCRIPT_LINE_INVALID');
  invalid(`echo message\x00injected\n${flash}`,'SCRIPT_LINE_INVALID');
  for (const issue of invalid(`@echo off\nunknown command\n${flash}`).diagnostics) {
    assert.ok(['error','warning','info'].includes(issue.severity));
    assert.equal(Number.isInteger(issue.line),true);
    assert.equal(typeof issue.code,'string');
    assert.equal(typeof issue.message,'string');
  }
});
