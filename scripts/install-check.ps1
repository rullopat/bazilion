# Runs scripts/install.ps1 on a packed package as a new Windows user would, and checks what it
# left: Bazilion's own Node.js, the bazilion command on the user's PATH, the Start menu entry, and
# a Bazilion that the entry starts, that signs a browser in once, that stops with its window and
# that the installer then updates. For CI's Windows runner, the only Windows it runs on:
#
#   pwsh scripts/install-check.ps1 <bazilion-x.y.z.tgz>
#
# It needs PowerShell 7 (pwsh) itself, and runs the installer in Windows PowerShell, as the
# command the website gives does.
#
# It changes the user's PATH and Start menu, which a runner throws away; elsewhere, run it as a
# user of its own.

param([Parameter(Mandatory = $true)][string]$Package)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Fail($text) { throw "install check: $text" }
function Say($text) { Write-Host "`n--- $text" }
function Wait-Until($seconds, $what, [scriptblock]$test) {
  $until = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $until) {
    if (& $test) { return }
    Start-Sleep -Seconds 1
  }
  Fail $what
}
function Get-FreePort {
  $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $port = $listener.LocalEndpoint.Port
  $listener.Stop()
  return $port
}
# Whether something answers at `url`, whatever it answers.
function Test-Answers($url) {
  try {
    Invoke-WebRequest -UseBasicParsing -SkipHttpErrorCheck -MaximumRedirection 0 -TimeoutSec 5 $url | Out-Null
    return $true
  } catch {
    return $false
  }
}
# The installer, in Windows PowerShell 5.1: what `powershell -c "irm … | iex"` runs it in.
function Invoke-Installer {
  & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $installer *>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { Fail "the installer failed (exit $LASTEXITCODE)" }
}

$Package = (Resolve-Path $Package).Path
$version = if ((Split-Path -Leaf $Package) -match '^bazilion-(.+)\.tgz$') { $Matches[1] } else { Fail "not a packed bazilion: $Package" }
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('bazilion-install-check-' + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $scratch | Out-Null
$env:LOCALAPPDATA = Join-Path $scratch 'AppData\Local'
$env:BAZILION_HOME = Join-Path $scratch 'home'
$env:BAZILION_PACKAGE = $Package
$env:BAZILION_NO_START = '1'
$installDir = Join-Path $env:LOCALAPPDATA 'Bazilion'
$bin = Join-Path $installDir 'bin'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Bazilion.lnk'
$installer = Join-Path $PSScriptRoot 'install.ps1'
$dashboard = $null

try {
  Say 'install'
  Write-Host (Invoke-Installer)
  $node = Join-Path $installDir 'node\node.exe'
  if (-not (Test-Path $node)) { Fail 'no Node.js of its own' }
  $shown = & (Join-Path $bin 'bazilion.cmd') --version
  if ($shown -ne $version) { Fail "the bazilion command says $shown, not $version" }
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User') -split ';'
  if ($userPath -notcontains $bin) { Fail "$bin is not on the user's PATH" }
  if (-not (Test-Path $shortcut)) { Fail 'no Start menu entry' }

  Say 'the Start menu entry starts Bazilion'
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
  if ($link.TargetPath -ne $node) { Fail "the entry runs $($link.TargetPath), not $node" }
  $web = Get-FreePort
  $daemon = Get-FreePort
  $arguments = "$($link.Arguments) --no-open --port $web --daemon-port $daemon"
  $dashboard = Start-Process -PassThru -FilePath $link.TargetPath -ArgumentList $arguments `
    -RedirectStandardOutput (Join-Path $scratch 'dashboard.out') `
    -RedirectStandardError (Join-Path $scratch 'dashboard.err')
  Wait-Until 180 'Bazilion did not start' { Test-Answers "http://127.0.0.1:$web/login" }

  Say 'a sign-in link signs a browser in once'
  $signIn = & (Join-Path $bin 'bazilion.cmd') open --print --port $web --daemon-port $daemon
  if (-not ($signIn -like "http://127.0.0.1:$web/api/login/link?code=*")) { Fail "no sign-in link: $signIn" }
  $page = Invoke-WebRequest -UseBasicParsing -SessionVariable browser $signIn
  if ($page.Content -notmatch '<meta http-equiv="refresh" content="0; url=/welcome">') { Fail 'the link did not sign in' }
  $welcome = Invoke-WebRequest -UseBasicParsing -WebSession $browser "http://127.0.0.1:$web/welcome"
  if ($welcome.StatusCode -ne 200) { Fail 'the session from the link did not open /welcome' }
  # Its answer is a redirect, which Invoke-WebRequest refuses to hand back unfollowed.
  $handler = [System.Net.Http.HttpClientHandler]::new()
  $handler.AllowAutoRedirect = $false
  $client = [System.Net.Http.HttpClient]::new($handler)
  try {
    $used = $client.GetAsync($signIn).GetAwaiter().GetResult()
    $location = "$($used.Headers.Location)"
    $status = [int]$used.StatusCode
  } finally {
    $client.Dispose()
  }
  if ($location -ne '/login?error=link' -and $location -ne "http://127.0.0.1:$web/login?error=link") {
    Fail "a used link was accepted again ($status $location)"
  }

  Say 'closing its window stops all of Bazilion'
  # What closing the window does to it: it is ended, with nothing asked. The daemon and the web
  # server it started end with it.
  Stop-Process -Id $dashboard.Id -Force
  Wait-Until 30 'the daemon outlived its dashboard' { -not (Test-Answers "http://127.0.0.1:$daemon/api/health") }
  Wait-Until 30 'the web UI outlived its dashboard' { -not (Test-Answers "http://127.0.0.1:$web/login") }
  $dashboard = $null

  Say 'running the installer again updates it, with the Node.js it has'
  $again = Invoke-Installer
  Write-Host $again
  if ($again -notmatch 'is already installed for Bazilion') { Fail 'the installer did not keep its Node.js' }
  $shown = & (Join-Path $bin 'bazilion.cmd') --version
  if ($shown -ne $version) { Fail "after the update the bazilion command says $shown" }

  Write-Host "`ninstall check: all passed"
} catch {
  foreach ($log in 'dashboard.out', 'dashboard.err') {
    $file = Join-Path $scratch $log
    if (Test-Path $file) { Write-Host "`n--- $log"; Get-Content $file -Tail 60 }
  }
  throw
} finally {
  if ($dashboard) { & "$env:SystemRoot\System32\taskkill.exe" /F /T /PID $dashboard.Id 2>$null | Out-Null }
}
