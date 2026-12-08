# Installs the desktop launcher and starts the current user's tray companion.
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\..')).Path
$url = 'http://127.0.0.1:8795/'
$icon = Join-Path $repo 'apps\personal-agent\src\web\pi.ico'
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$startup = [Environment]::GetFolderPath('Startup')
$shell = New-Object -ComObject WScript.Shell
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'
$chrome = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
$browser = @($edge, $chrome) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1

$desktopLink = $shell.CreateShortcut((Join-Path $desktop 'Personal Agent.lnk'))
if ($browser) {
    $desktopLink.TargetPath = $browser
    $desktopLink.Arguments = "--app=$url"
} else {
    $desktopLink.TargetPath = Join-Path $env:WINDIR 'explorer.exe'
    $desktopLink.Arguments = $url
}
$desktopLink.IconLocation = "$icon,0"
$desktopLink.Description = 'Open the Pi Personal Agent workspace'
$desktopLink.Save()

$oldLink = Join-Path $desktop 'Personal Agent.url'
$backup = Join-Path $repo '.artifacts\personal-agent\previous-desktop.url'
if ((Test-Path -LiteralPath $oldLink -PathType Leaf) -and -not (Test-Path -LiteralPath $backup)) {
    if ((Get-Content -LiteralPath $oldLink) -contains "URL=$url") {
        Move-Item -LiteralPath $oldLink -Destination $backup
    }
}

$powershell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$trayScript = Join-Path $PSScriptRoot 'workspace-tray.ps1'
$trayArgs = '-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $trayScript
$trayLink = $shell.CreateShortcut((Join-Path $startup 'Pi Personal Agent Tray.lnk'))
$trayLink.TargetPath = $powershell
$trayLink.Arguments = $trayArgs
$trayLink.WorkingDirectory = $repo
$trayLink.IconLocation = "$icon,0"
$trayLink.Description = 'Show Pi Personal Agent status in the notification area'
$trayLink.Save()

Start-Process -FilePath $powershell -ArgumentList $trayArgs -WindowStyle Hidden
Get-Item -LiteralPath $desktopLink.FullName, $trayLink.FullName | Select-Object -ExpandProperty FullName
