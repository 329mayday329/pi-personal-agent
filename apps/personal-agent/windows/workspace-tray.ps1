# Displays the running gateway's status in the Windows notification area.
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\..')).Path
$tokenPath = Join-Path $repo '.artifacts\personal-agent\gateway-token'
$shortcut = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Personal Agent.lnk'
$iconPath = Join-Path $repo 'apps\personal-agent\src\web\pi.ico'
$mutex = [Threading.Mutex]::new($false, 'Local\PiPersonalAgentWorkspace')
try {
    try { $owned = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned = $true }
    if (-not $owned) { return }

    $app = [Windows.Forms.ApplicationContext]::new()
    $icon = [Drawing.Icon]::new($iconPath)
    $tray = [Windows.Forms.NotifyIcon]::new()
    $menu = [Windows.Forms.ContextMenuStrip]::new()
    $timer = [Windows.Forms.Timer]::new()

    try {
        $statusItem = $menu.Items.Add('Pi · 正在连接')
        $statusItem.Enabled = $false
        $openItem = $menu.Items.Add('打开 Pi 工作台')
        $exitItem = $menu.Items.Add('退出托盘')
        $openItem.add_Click({ Start-Process -FilePath $shortcut })
        $exitItem.add_Click({ $app.ExitThread() })
        $tray.add_DoubleClick({ Start-Process -FilePath $shortcut })
        $tray.Icon = $icon
        $tray.ContextMenuStrip = $menu
        $tray.Text = $statusItem.Text
        $tray.Visible = $true

        $refresh = {
            try {
                $token = [IO.File]::ReadAllText($tokenPath).Trim()
                $snapshot = Invoke-RestMethod -UseBasicParsing -Uri 'http://127.0.0.1:8795/v1/status' `
                    -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 2
                $label = if ($snapshot.working) { '运行中' } elseif ($snapshot.pendingApprovals -gt 0) {
                    "待确认 $($snapshot.pendingApprovals) 项"
                } else { '在线 · 待命' }
            } catch {
                $label = '服务离线'
            }
            $statusItem.Text = "Pi · $label"
            $tray.Text = $statusItem.Text
        }
        $timer.Interval = 10000
        $timer.add_Tick($refresh)
        $timer.Start()
        & $refresh
        [Windows.Forms.Application]::Run($app)
    } finally {
        $timer.Dispose()
        $tray.Visible = $false
        $tray.Dispose()
        $menu.Dispose()
        $icon.Dispose()
        $app.Dispose()
        $mutex.ReleaseMutex()
    }
} finally {
    $mutex.Dispose()
}
