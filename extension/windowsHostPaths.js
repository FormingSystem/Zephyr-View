'use strict';

const path = require('node:path').win32;
const execute = require('node:util').promisify(require('node:child_process').execFile);

// One read-only host query, independent of the VS Code launch environment.
// No workspace values are interpolated into this script.
const query = String.raw`
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'SilentlyContinue'
$tools = @{'7z'=@(); git=@(); cmake=@(); python=@()}
foreach ($key in 'HKCU:\Software','HKLM:\Software','HKLM:\Software\WOW6432Node') {
  $zip = Get-ItemProperty -LiteralPath "$key\7-Zip"
  $win = "$key\Microsoft\Windows\CurrentVersion"
  $app = Get-ItemProperty -LiteralPath "$win\App Paths\7zFM.exe"
  $uninstall = Get-ItemProperty -LiteralPath "$win\Uninstall\7-Zip"
  $tools['7z'] += @($zip.Path64, $zip.Path, $app.Path, $uninstall.InstallLocation)
  if ($app.'(default)') { $tools['7z'] += [IO.Path]::GetDirectoryName($app.'(default)') }
  $git = (Get-ItemProperty -LiteralPath "$key\GitForWindows").InstallPath
  if ($git) { $tools.git += [IO.Path]::Combine($git,'cmd') }
  $cmake = (Get-ItemProperty -LiteralPath "$key\Kitware\CMake").InstallDir
  if ($cmake) { $tools.cmake += [IO.Path]::Combine($cmake,'bin') }
  foreach ($company in Get-ChildItem -LiteralPath "$key\Python") {
    foreach ($version in Get-ChildItem -LiteralPath $company.PSPath) {
      $info = Get-ItemProperty -LiteralPath "$($version.PSPath)\InstallPath"
      if ($info.ExecutablePath) { $tools.python += $info.ExecutablePath }
      elseif ($info.'(default)') { $tools.python += [IO.Path]::Combine($info.'(default)','python.exe') }
    }
  }
}
$paths = foreach ($scope in 'Machine','User') { [Environment]::GetEnvironmentVariable('Path',$scope) -split ';' }
@{ path=@($paths); programs=$tools } | ConvertTo-Json -Compress -Depth 4
`;

function absolute(values) {
  if (!Array.isArray(values)) return [];
  const result = new Set();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const clean = value.trim().replace(/^"|"$/g, '');
    if (/^[a-z]:[\\/]/i.test(clean) && !clean.includes('\0')) result.add(path.normalize(clean));
  }
  return [...result];
}

async function queryWindowsPaths(root, run = execute) {
  if (!root || !path.isAbsolute(root)) return {};
  try {
    const powershell = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const {stdout} = await run(powershell, ['-NoLogo','-NoProfile','-NonInteractive','-Command',query],
      {windowsHide:true, timeout:4500, maxBuffer:256 * 1024});
    const data = JSON.parse(stdout);
    const programs = Object.fromEntries(['7z','git','cmake','python'].map(name => [name,absolute(data.programs?.[name])]));
    return {path:absolute(data.path), programs};
  } catch {
    // Restricted hosts still have PATH, user-selected tools and known install directories.
    return {};
  }
}

let cached;
function invalidateHostPaths() { cached = undefined; }

function readHostPaths() {
  if (process.platform !== 'win32') return Promise.resolve({});
  if (!cached || Date.now() >= cached.expires) {
    cached = {expires:Date.now() + 30000, value:queryWindowsPaths(process.env.SystemRoot)};
  }
  return cached.value;
}

module.exports = {readHostPaths, invalidateHostPaths, queryWindowsPaths};
