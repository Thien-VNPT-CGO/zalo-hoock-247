# Keo SSH reverse tunnel tu may Windows (chay tool admin + portal :8686) len VPS.
# Tren VPS: nginx HTTPS https://zalo-hub-247.duckdns.org -> 127.0.0.1:8686 (tunnel) -> may Windows.
# Tu dong ket noi lai khi mang roi / VPS restart / ssh thoat.
#
# Cau hinh qua bien moi truong (tuy chon):
#   ZPC_TUNNEL_HOST        mac dinh root@103.167.89.125
#   ZPC_TUNNEL_KEY         mac dinh %USERPROFILE%\.ssh\umbomilk_vps
#   ZPC_TUNNEL_LOCAL_PORT  cong portal tren may Windows (mac dinh 8686)
#   ZPC_TUNNEL_REMOTE_PORT cong bind tren VPS (mac dinh 8686)

param(
  [string]$SshHost = $(if ($env:ZPC_TUNNEL_HOST) { $env:ZPC_TUNNEL_HOST } else { 'root@103.167.89.125' }),
  [string]$KeyPath = $(if ($env:ZPC_TUNNEL_KEY) { $env:ZPC_TUNNEL_KEY } else { Join-Path $env:USERPROFILE '.ssh\umbomilk_vps' }),
  [int]$LocalPort = $(if ($env:ZPC_TUNNEL_LOCAL_PORT) { [int]$env:ZPC_TUNNEL_LOCAL_PORT } else { 8686 }),
  [int]$RemotePort = $(if ($env:ZPC_TUNNEL_REMOTE_PORT) { [int]$env:ZPC_TUNNEL_REMOTE_PORT } else { 8686 })
)

$ErrorActionPreference = 'Continue'

# Chi cho phep 1 tien trinh tunnel trong cung phien nguoi dung.
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\ZaloHubVpsTunnel', [ref]$createdNew)
if (-not $createdNew) { exit 0 }

$logDir = Join-Path $env:LOCALAPPDATA 'ZaloHub'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'tunnel.log'
$errLog = Join-Path $logDir 'tunnel-ssh.err.log'
$outLog = Join-Path $logDir 'tunnel-ssh.out.log'

function Write-TunnelLog([string]$Message) {
  try {
    if ((Test-Path $log) -and ((Get-Item $log).Length -gt 1048576)) {
      $tail = Get-Content $log -Tail 300 -ErrorAction SilentlyContinue
      Set-Content -Path $log -Value $tail -Encoding UTF8
    }
    Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message) -Encoding UTF8
  } catch { }
}

$sshExe = Join-Path $env:WINDIR 'System32\OpenSSH\ssh.exe'
if (-not (Test-Path $sshExe)) {
  $cmd = Get-Command ssh.exe -ErrorAction SilentlyContinue
  if ($cmd) { $sshExe = $cmd.Source } else { $sshExe = 'ssh.exe' }
}

Write-TunnelLog "Tunnel starting: $SshHost (remote 127.0.0.1:$RemotePort -> local 127.0.0.1:$LocalPort)"

while ($true) {
  if (-not (Test-Path $KeyPath)) {
    Write-TunnelLog "Missing SSH key: $KeyPath - retry in 30s"
    Start-Sleep -Seconds 30
    continue
  }

  Write-TunnelLog "Connecting..."
  $sshArgs = @(
    '-N', '-T',
    '-i', ('"{0}"' -f $KeyPath),
    '-o', 'IdentitiesOnly=yes',
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=20',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'TCPKeepAlive=yes',
    '-o', 'ConnectTimeout=15',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-R', "127.0.0.1:${RemotePort}:127.0.0.1:${LocalPort}",
    $SshHost
  )

  $proc = $null
  try {
    $proc = Start-Process -FilePath $sshExe -ArgumentList $sshArgs -WindowStyle Hidden -PassThru -RedirectStandardError $errLog -RedirectStandardOutput $outLog
    $proc.WaitForExit()
    $code = $proc.ExitCode
  } catch {
    $code = -1
    Write-TunnelLog ("ssh start failed: {0}" -f $_.Exception.Message)
  }

  $errText = ''
  try { $errText = (Get-Content $errLog -Tail 3 -ErrorAction SilentlyContinue) -join ' | ' } catch { }
  Write-TunnelLog ("Tunnel exited (code={0}). {1} Reconnecting in 5s" -f $code, $errText)
  Start-Sleep -Seconds 5
}
