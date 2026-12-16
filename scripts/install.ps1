# Installs Bazilion on Windows (in beta) for one user, with nothing else needed first:
#
#   powershell -c "irm https://bazilion.com/install.ps1 | iex"
#
# - Node.js: its own copy, in %LOCALAPPDATA%\Bazilion\node, checked against nodejs.org's
#   checksums. Any other Node on the computer is left alone and not used.
# - Bazilion: the npm package, in %LOCALAPPDATA%\Bazilion, with a `bazilion` command in
#   %LOCALAPPDATA%\Bazilion\bin, which is added to your PATH (your own, not every user's).
# - Bazilion in the Start menu: it starts Bazilion in a window of its own and opens it in your
#   browser, signed in; closing that window stops Bazilion. The installer starts it once at its
#   end. Data lives in %USERPROFILE%\.bazilion, as with any install.
#
# Running it again updates everything (stop Bazilion first: Windows does not let a running
# program's files be replaced). Agents run their commands in Git for Windows' bash, which is not
# installed here: https://git-scm.com/download/win. The website serves a copy of this file.
#
# Settings, all optional:
#   BAZILION_VERSION       the version to install (default: latest)
#   BAZILION_PACKAGE       a package file (.tgz) to install instead, for testing
#   BAZILION_PORT          the web UI's port (default 22945)
#   BAZILION_DAEMON_PORT   the daemon's port (default 22946)
#   BAZILION_NO_OPEN=1     do not open the browser; print how to sign in instead
#   BAZILION_NO_START=1    install, and do not start Bazilion

$ErrorActionPreference = 'Stop'
# Invoke-WebRequest draws its progress slowly enough to slow the download down.
$ProgressPreference = 'SilentlyContinue'
# Windows PowerShell 5.1 may still offer TLS 1.0 first, which nodejs.org refuses.
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$NodeVersion = '26.12.1'
$InstallDir = Join-Path $env:LOCALAPPDATA 'Bazilion'
$BinDir = Join-Path $InstallDir 'bin'
$NodeDir = Join-Path $InstallDir 'node'
$Node = Join-Path $NodeDir 'node.exe'
$Npm = Join-Path $NodeDir 'npm.cmd'
$Cli = Join-Path $InstallDir 'node_modules\bazilion\dist\cli.js'
$Shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Bazilion.lnk'
$WrapperMark = 'REM Made by the Bazilion installer.'

function Say($text) { Write-Host "`n==> $text" }
function Fail($text) {
  Write-Host "`nBazilion could not be installed: $text" -ForegroundColor Red
  # A script run with `iex` must not close the window it runs in: it stops here.
  throw "Bazilion could not be installed: $text"
}

# Windows PowerShell makes an error of each line a program writes to its error output when that
# output is captured, which 'Stop' would make fatal: programs run with 'Continue', their lines are
# passed on as text, and their exit code says how they did.
function Invoke-Program($path, [string[]]$arguments) {
  $saved = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $path @arguments 2>&1 | ForEach-Object { "$_" } }
  finally { $ErrorActionPreference = $saved }
}

$arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
switch ($arch) {
  'AMD64' { $arch = 'x64' }
  'ARM64' { $arch = 'arm64' }
  default { Fail "this kind of computer ($arch) is not supported." }
}

# Bazilion's own Node is kept while it is a version Bazilion supports: 26.12.1 or a later 26.x.
function Test-SupportedNode {
  if (-not (Test-Path $Node)) { return $false }
  $version = Invoke-Program $Node @('-p', 'process.versions.node') | Select-Object -First 1
  if (-not ($version -match '^(\d+)\.(\d+)\.(\d+)$')) { return $false }
  $major, $minor, $patch = [int]$Matches[1], [int]$Matches[2], [int]$Matches[3]
  return $major -eq 26 -and ($minor -gt 12 -or ($minor -eq 12 -and $patch -ge 1))
}

function Install-Node {
  if (Test-SupportedNode) {
    Say "Node.js $(Invoke-Program $Node @('-v')) is already installed for Bazilion"
    return
  }
  $name = "node-v$NodeVersion-win-$arch"
  $base = "https://nodejs.org/dist/v$NodeVersion"
  $work = Join-Path ([IO.Path]::GetTempPath()) ("bazilion-node-" + [Guid]::NewGuid())
  New-Item -ItemType Directory -Path $work | Out-Null
  Say "Downloading Node.js $NodeVersion for Bazilion (about 35 MB)"
  try {
    Invoke-WebRequest -UseBasicParsing "$base/SHASUMS256.txt" -OutFile (Join-Path $work 'SHASUMS256.txt')
    Invoke-WebRequest -UseBasicParsing "$base/$name.zip" -OutFile (Join-Path $work "$name.zip")
  } catch {
    Fail 'could not download Node.js from nodejs.org. Check the internet connection and try again.'
  }
  $line = Get-Content (Join-Path $work 'SHASUMS256.txt') | Where-Object { $_ -match "  $name\.zip$" }
  $expected = if ($line) { ($line -split '\s+')[0] } else { '' }
  $actual = (Get-FileHash -Algorithm SHA256 (Join-Path $work "$name.zip")).Hash.ToLower()
  if (-not $expected -or $expected -ne $actual) {
    Fail 'the Node.js download did not match its checksum. Try again later.'
  }
  Expand-Archive -Path (Join-Path $work "$name.zip") -DestinationPath $work
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  if (Test-Path $NodeDir) { Remove-Item -Recurse -Force $NodeDir }
  Move-Item (Join-Path $work $name) $NodeDir
  Remove-Item -Recurse -Force $work
}

function Install-Bazilion {
  $spec = if ($env:BAZILION_PACKAGE) { $env:BAZILION_PACKAGE }
    elseif ($env:BAZILION_VERSION) { "bazilion@$($env:BAZILION_VERSION)" }
    else { 'bazilion@latest' }
  Say 'Installing Bazilion'
  # Its own Node runs npm and the package's install scripts.
  $env:Path = "$NodeDir;$env:Path"
  Invoke-Program $Npm @('install', '--global', '--prefix', $InstallDir, '--no-fund', '--no-audit', '--loglevel=error', $spec) |
    ForEach-Object { Write-Host $_ }
  if ($LASTEXITCODE -ne 0) {
    Fail 'npm could not install Bazilion; what it printed above says why. Is Bazilion still running? Stop it first.'
  }
  if (-not (Test-Path $Cli)) { Fail "the installed package has no $Cli." }
}

function Install-Command {
  $wrapper = Join-Path $BinDir 'bazilion.cmd'
  if ((Test-Path $wrapper) -and -not (Select-String -Quiet -SimpleMatch $WrapperMark $wrapper)) {
    Write-Host "$wrapper is not ours, so it was left as it is."
    return
  }
  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
  # It names its folder (%~dp0, bin\) rather than yours, which cmd would read in another
  # encoding when it holds letters beyond ASCII.
  $text = "@echo off`r`n$WrapperMark It runs Bazilion with its own Node.js.`r`n`"%~dp0..\node\node.exe`" `"%~dp0..\node_modules\bazilion\dist\cli.js`" %*`r`n"
  [IO.File]::WriteAllText($wrapper, $text, [Text.Encoding]::ASCII)
  # Your PATH, as Windows keeps it for you, so that new windows find the command. It is read and
  # written as it is stored: read through .NET, names such as %USERPROFILE% in it would come back
  # expanded, and be lost when written.
  $environment = (Get-Item 'HKCU:\').OpenSubKey('Environment', $true)
  try {
    $path = $environment.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $parts = @($path -split ';' | Where-Object { $_ })
    if ($parts -notcontains $BinDir) {
      $environment.SetValue('Path', (($parts + $BinDir) -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
      # Removing a variable that is not there tells the open programs that the environment changed.
      [Environment]::SetEnvironmentVariable('BAZILION_INSTALLER_PATH', $null, 'User')
    }
  } finally {
    $environment.Close()
  }
}

function Install-Shortcut($arguments) {
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut($Shortcut)
  $link.TargetPath = $Node
  $link.Arguments = $arguments
  $link.WorkingDirectory = $env:USERPROFILE
  $link.Description = 'Start Bazilion and open it in your browser'
  $link.Save()
}

Install-Node
Install-Bazilion
Install-Command
$version = Invoke-Program $Node @($Cli, '--version') | Select-Object -Last 1

$ports = @()
if ($env:BAZILION_PORT) { $ports += @('--port', $env:BAZILION_PORT) }
if ($env:BAZILION_DAEMON_PORT) { $ports += @('--daemon-port', $env:BAZILION_DAEMON_PORT) }
$dashboard = (@("`"$Cli`"", 'dashboard') + $ports) -join ' '
Install-Shortcut $dashboard

if ($env:BAZILION_NO_START -eq '1') {
  Write-Host "`nBazilion $version is installed. Start it from the Start menu (Bazilion), or with: bazilion dashboard"
} else {
  Say 'Starting Bazilion in a window of its own (the first start can take a minute)'
  $started = if ($env:BAZILION_NO_OPEN -eq '1') { "$dashboard --no-open" } else { $dashboard }
  Start-Process -FilePath $Node -ArgumentList $started -WorkingDirectory $env:USERPROFILE -WindowStyle Minimized
  $how = if ($env:BAZILION_NO_OPEN -eq '1') {
    "Sign in with the link that prints, opened within two minutes on this computer:`n`n  bazilion open --print"
  } else {
    'It opens in your browser, signed in, once it has started.'
  }
  Write-Host @"

Bazilion $version is installed and starting. $how

  - Next time, start it from the Start menu: Bazilion.
  - It runs while its window is open; closing that window stops it.
  - Agents run their commands in Git for Windows' bash: https://git-scm.com/download/win
  - To update, close Bazilion's window and run this installer again.
"@
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host "`nGit for Windows is not installed: Agents cannot run commands until it is (https://git-scm.com/download/win)."
}
Write-Host "`n(The bazilion command is in $BinDir, on your PATH in new terminal windows.)"
