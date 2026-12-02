# S5.18 一键卸载辅助进程
# 由主进程写入临时目录后启动；confirm 只负责两次确认，progress 负责等待主进程退出并调用安装目录内的 uninstall.exe。
param(
  [Parameter(Mandatory = $true)][ValidateSet("confirm", "progress")][string]$Mode,
  [Parameter(Mandatory = $true)][int]$AppPid,
  [Parameter(Mandatory = $true)][string]$Uninstaller,
  [Parameter(Mandatory = $true)][string]$AppDir,
  [Parameter(Mandatory = $true)][string]$ImageStanding,
  [Parameter(Mandatory = $true)][string]$ImageDisappointed,
  [Parameter(Mandatory = $true)][string]$ImageSleep,
  [Parameter(Mandatory = $true)][string]$LogPath
)

$ErrorActionPreference = "Stop"
$script:keepTemp = $false
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

function Write-HelperLog([string]$Message) {
  try {
    Add-Content -LiteralPath $LogPath -Value ("{0:o} {1}" -f (Get-Date), $Message) -Encoding UTF8
  } catch {
    # 日志失败不能影响卸载流程
  }
}

function New-BaseForm([string]$Title) {
  $form = New-Object System.Windows.Forms.Form
  $form.Text = $Title
  $form.ClientSize = New-Object System.Drawing.Size(504, 241)
  $form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
  $form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.ShowInTaskbar = $true
  $form.TopMost = $false
  $form.BackColor = [System.Drawing.Color]::White
  $form.Font = New-Object System.Drawing.Font("Microsoft YaHei", 9)
  $form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::Dpi
  $script:dialogClamping = $false
  $form.Add_LocationChanged({
    param($sender, $eventArgs)
    if ($script:dialogClamping) { return }
    $script:dialogClamping = $true
    try {
      $area = [System.Windows.Forms.Screen]::FromControl($sender).WorkingArea
      $maxX = $area.Right - $sender.Width
      $maxY = $area.Bottom - $sender.Height
      $x = [Math]::Min([Math]::Max($sender.Left, $area.Left), $maxX)
      $y = [Math]::Min([Math]::Max($sender.Top, $area.Top), $maxY)
      if ($x -ne $sender.Left -or $y -ne $sender.Top) {
        $sender.Location = New-Object System.Drawing.Point($x, $y)
      }
    } finally {
      $script:dialogClamping = $false
    }
  })
  return $form
}

function Add-PetImage($Form, [string]$ImagePath) {
  if (-not (Test-Path -LiteralPath $ImagePath)) {
    throw "缺少奶龙图片：$ImagePath"
  }
  $picture = New-Object System.Windows.Forms.PictureBox
  $picture.Location = New-Object System.Drawing.Point(20, 40)
  $picture.Size = New-Object System.Drawing.Size(160, 160)
  $picture.SizeMode = [System.Windows.Forms.PictureBoxSizeMode]::Zoom
  $picture.BackColor = [System.Drawing.Color]::White
  $picture.Image = [System.Drawing.Image]::FromFile($ImagePath)
  $Form.Controls.Add($picture)
  return $picture
}

function Add-Copy($Form, [string]$Heading, [string]$Body) {
  $title = New-Object System.Windows.Forms.Label
  $title.Location = New-Object System.Drawing.Point(200, 40)
  $title.Size = New-Object System.Drawing.Size(284, 52)
  $title.Font = New-Object System.Drawing.Font("Microsoft YaHei", 14, [System.Drawing.FontStyle]::Bold)
  $title.ForeColor = [System.Drawing.Color]::FromArgb(54, 42, 30)
  $title.Text = $Heading
  $title.TextAlign = [System.Drawing.ContentAlignment]::MiddleLeft
  $Form.Controls.Add($title)

  $text = New-Object System.Windows.Forms.Label
  $text.Location = New-Object System.Drawing.Point(200, 98)
  $text.Size = New-Object System.Drawing.Size(284, 80)
  $text.Font = New-Object System.Drawing.Font("Microsoft YaHei", 10)
  $text.ForeColor = [System.Drawing.Color]::FromArgb(92, 78, 64)
  $text.Text = $Body
  $text.TextAlign = [System.Drawing.ContentAlignment]::TopLeft
  $Form.Controls.Add($text)
}

function Add-ConfirmButtons($Form) {
  $no = New-Object System.Windows.Forms.Button
  $no.Location = New-Object System.Drawing.Point(300, 190)
  $no.Size = New-Object System.Drawing.Size(88, 32)
  $no.Text = "否"
  $no.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
  $Form.Controls.Add($no)

  $yes = New-Object System.Windows.Forms.Button
  $yes.Location = New-Object System.Drawing.Point(400, 190)
  $yes.Size = New-Object System.Drawing.Size(88, 32)
  $yes.Text = "是"
  $yes.DialogResult = [System.Windows.Forms.DialogResult]::OK
  $Form.Controls.Add($yes)

  $Form.AcceptButton = $yes
  $Form.CancelButton = $no
}

function Show-ConfirmDialog([string]$ImagePath, [string]$Heading, [string]$Body) {
  $form = New-BaseForm("奶龙桌宠 · 卸载确认")
  [void](Add-PetImage $form $ImagePath)
  Add-Copy $form $Heading $Body
  Add-ConfirmButtons $form
  $result = $form.ShowDialog()
  $form.Dispose()
  return $result -eq [System.Windows.Forms.DialogResult]::OK
}

function Invoke-Confirm {
  $title1 = "你真的要卸载奶龙吗？"
  $body1 = "卸载会移除应用本体、开机自启项、开始菜单与桌面快捷方式，清理设置、自定义文本、位置、缓存与临时文件；不会删除你的备份文件、安装包或系统 WebView2。"
  if (-not (Show-ConfirmDialog $ImageStanding $title1 $body1)) {
    Write-HelperLog "confirm step 1: no"
    exit 2
  }
  Write-HelperLog "confirm step 1: yes"

  $title2 = "你真的要卸载奶龙吗！！！"
  $body2 = "这是第二次强确认；确认后将开始卸载，操作不可撤销。"
  if (-not (Show-ConfirmDialog $ImageDisappointed $title2 $body2)) {
    Write-HelperLog "confirm step 2: no"
    exit 2
  }
  Write-HelperLog "confirm step 2: yes"
  exit 0
}

function Pump-Messages([int]$Milliseconds) {
  $end = [DateTime]::UtcNow.AddMilliseconds($Milliseconds)
  while ([DateTime]::UtcNow -lt $end) {
    if (-not $script:uiClosed) {
      try { [System.Windows.Forms.Application]::DoEvents() } catch { }
    }
    Start-Sleep -Milliseconds 50
  }
}

function Set-ProgressValue([int]$Value) {
  if ($script:uiClosed) { return }
  try { $script:progress.Value = $Value } catch { }
}

function Set-StatusText([string]$Message) {
  if ($script:uiClosed) { return }
  try { $script:status.Text = $Message } catch { }
}

function Show-Failure([string]$Message) {
  Write-HelperLog ("failure: " + $Message)
  $script:keepTemp = $true
  if ($script:uiClosed) {
    exit 1
  }
  Set-StatusText $Message
  Set-ProgressValue 60
  try { $script:open.Visible = $true } catch { }
  while ($script:form.Visible) {
    Pump-Messages 150
  }
  exit 1
}

function Get-AppDataEntries {
  return @(
    @{ Name = "roaming"; Source = (Join-Path $env:APPDATA "com.nailong.pet") },
    @{ Name = "local"; Source = (Join-Path $env:LOCALAPPDATA "com.nailong.pet") }
  )
}

function Backup-AppData {
  $script:dataBackupRoot = Join-Path $env:TEMP ("nailong-uninstall-data-" + [Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $script:dataBackupRoot -Force | Out-Null
  $script:dataBackupPairs = @()
  foreach ($entry in Get-AppDataEntries) {
    if (Test-Path -LiteralPath $entry.Source) {
      $destination = Join-Path $script:dataBackupRoot $entry.Name
      Copy-Item -LiteralPath $entry.Source -Destination $destination -Recurse -Force
      $script:dataBackupPairs += @{ Source = $entry.Source; Backup = $destination }
      Write-HelperLog ("data backed up: " + $entry.Source)
    }
  }
}

function Restore-AppData {
  $restored = $true
  foreach ($pair in $script:dataBackupPairs) {
    try {
      if (Test-Path -LiteralPath $pair.Backup) {
        if (Test-Path -LiteralPath $pair.Source) {
          Remove-Item -LiteralPath $pair.Source -Recurse -Force -ErrorAction Stop
        }
        $parent = Split-Path -Parent $pair.Source
        if (-not (Test-Path -LiteralPath $parent)) {
          New-Item -ItemType Directory -Path $parent -Force | Out-Null
        }
        Copy-Item -LiteralPath $pair.Backup -Destination $pair.Source -Recurse -Force -ErrorAction Stop
        Write-HelperLog ("data restored: " + $pair.Source)
      }
    } catch {
      $restored = $false
      Write-HelperLog ("data restore failed: " + $_.Exception.Message)
    }
  }
  if ($restored -and $script:dataBackupRoot) {
    try { Remove-Item -LiteralPath $script:dataBackupRoot -Recurse -Force -ErrorAction SilentlyContinue } catch { }
  }
  return $restored
}

function Remove-AppDataAfterSuccess {
  foreach ($entry in Get-AppDataEntries) {
    if (Test-Path -LiteralPath $entry.Source) {
      try { Remove-Item -LiteralPath $entry.Source -Recurse -Force -ErrorAction SilentlyContinue } catch { }
    }
  }
  if ($script:dataBackupRoot) {
    try { Remove-Item -LiteralPath $script:dataBackupRoot -Recurse -Force -ErrorAction SilentlyContinue } catch { }
  }
}

function Invoke-Progress {
  $script:form = New-BaseForm("奶龙桌宠 · 卸载")
  [void](Add-PetImage $script:form $ImageSleep)

  $heading = New-Object System.Windows.Forms.Label
  $heading.Location = New-Object System.Drawing.Point(200, 40)
  $heading.Size = New-Object System.Drawing.Size(284, 40)
  $heading.Font = New-Object System.Drawing.Font("Microsoft YaHei", 14, [System.Drawing.FontStyle]::Bold)
  $heading.ForeColor = [System.Drawing.Color]::FromArgb(54, 42, 30)
  $heading.Text = "正在卸载奶龙"
  $script:form.Controls.Add($heading)

  $body = New-Object System.Windows.Forms.Label
  $body.Location = New-Object System.Drawing.Point(200, 82)
  $body.Size = New-Object System.Drawing.Size(284, 30)
  $body.Font = New-Object System.Drawing.Font("Microsoft YaHei", 10)
  $body.ForeColor = [System.Drawing.Color]::FromArgb(92, 78, 64)
  $body.Text = "再见，愿你还做奶家人！"
  $script:form.Controls.Add($body)

  $script:progress = New-Object System.Windows.Forms.ProgressBar
  $script:progress.Location = New-Object System.Drawing.Point(200, 123)
  $script:progress.Size = New-Object System.Drawing.Size(284, 20)
  $script:progress.Minimum = 0
  $script:progress.Maximum = 100
  $script:progress.Style = [System.Windows.Forms.ProgressBarStyle]::Continuous
  $script:progress.Value = 10
  $script:form.Controls.Add($script:progress)

  $script:status = New-Object System.Windows.Forms.Label
  $script:status.Location = New-Object System.Drawing.Point(200, 151)
  $script:status.Size = New-Object System.Drawing.Size(284, 32)
  $script:status.Font = New-Object System.Drawing.Font("Microsoft YaHei", 9)
  $script:status.ForeColor = [System.Drawing.Color]::FromArgb(92, 78, 64)
  $script:status.Text = "正在等待奶龙窗口退出…"
  $script:form.Controls.Add($script:status)

  $script:open = New-Object System.Windows.Forms.Button
  $script:open.Location = New-Object System.Drawing.Point(200, 190)
  $script:open.Size = New-Object System.Drawing.Size(140, 32)
  $script:open.Text = "打开安装目录"
  $script:open.Visible = $false
  $script:open.Add_Click({
    try {
      Start-Process -FilePath "explorer.exe" -ArgumentList ("`"$AppDir`"")
    } catch {
      Write-HelperLog ("open directory failed: " + $_.Exception.Message)
    }
  })
  $script:form.Controls.Add($script:open)

  $note = New-Object System.Windows.Forms.Label
  $note.Location = New-Object System.Drawing.Point(20, 220)
  $note.Size = New-Object System.Drawing.Size(464, 16)
  $note.Font = New-Object System.Drawing.Font("Microsoft YaHei", 8)
  $note.ForeColor = [System.Drawing.Color]::FromArgb(128, 116, 102)
  $note.Text = "进度按阶段推进，不代表逐文件百分比；关闭窗口不会取消卸载。"
  $script:form.Controls.Add($note)

  $script:uiClosed = $false
  $script:form.Add_FormClosing({ $script:uiClosed = $true })
  $script:form.Show()
  [System.Windows.Forms.Application]::DoEvents()
  Pump-Messages 250

  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  while ($null -ne (Get-Process -Id $AppPid -ErrorAction SilentlyContinue)) {
    if ([DateTime]::UtcNow -gt $deadline) {
      Show-Failure "等待应用退出超时；请手动运行安装目录中的卸载程序。"
    }
    Pump-Messages 150
  }

  Set-ProgressValue 25
  if (-not (Test-Path -LiteralPath $Uninstaller)) {
    Write-HelperLog ("uninstaller not found: " + $Uninstaller)
    Show-Failure "未找到安装目录中的卸载程序；未删除任何用户数据，请手动处理。"
  }

  Set-StatusText "正在备份用户数据…"
  Pump-Messages 800
  try {
    Backup-AppData
  } catch {
    Write-HelperLog ("backup data failed: " + $_.Exception.Message)
    Show-Failure "用户数据备份失败，未执行卸载；请手动处理。"
  }

  Set-ProgressValue 45
  Set-StatusText "正在运行卸载程序…"
  Pump-Messages 150

  try {
    $proc = Start-Process -FilePath $Uninstaller -ArgumentList "/S" -PassThru -ErrorAction Stop
  } catch {
    Write-HelperLog ("start uninstaller failed: " + $_.Exception.Message)
    [void](Restore-AppData)
    Show-Failure "卸载程序启动失败；请手动运行安装目录中的卸载程序。"
  }

  while (-not $proc.HasExited) {
    $proc.Refresh()
    Pump-Messages 150
  }

  if ($proc.ExitCode -ne 0) {
    Write-HelperLog ("uninstaller exit code: " + $proc.ExitCode)
    $restored = Restore-AppData
    if ($restored) {
      Show-Failure "卸载未完成；用户数据已从临时备份恢复，请手动运行安装目录中的卸载程序。"
    } else {
      Show-Failure "卸载未完成；用户数据恢复失败，临时备份保留在 $script:dataBackupRoot。"
    }
  }
  Write-HelperLog "uninstaller exit code: 0 (success)"

  Remove-AppDataAfterSuccess
  Set-ProgressValue 100
  Set-StatusText "卸载完成"
  Pump-Messages 1200
  if (-not $script:uiClosed -and $script:form.Visible) {
    $script:form.Close()
  }
  Write-HelperLog "uninstaller completed"
  exit 0
}

try {
  if ($Mode -eq "confirm") {
    Invoke-Confirm
  } else {
    Invoke-Progress
  }
} catch {
  Write-HelperLog ("FATAL: " + $_.Exception.Message)
  $script:keepTemp = $true
  try {
    [System.Windows.Forms.MessageBox]::Show("卸载流程启动失败，请手动运行安装目录中的卸载程序。", "奶龙桌宠", "OK", "Error") | Out-Null
  } catch {
    # 忽略 UI 异常
  }
  exit 1
} finally {
  if ($Mode -eq "progress" -and -not $script:keepTemp) {
    foreach ($path in @($ImageStanding, $ImageDisappointed, $ImageSleep, $LogPath)) {
      try { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue } catch { }
    }
    try { Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue } catch { }
    try { Remove-Item -LiteralPath (Split-Path -Parent $PSCommandPath) -Force -ErrorAction SilentlyContinue } catch { }
  } elseif ($Mode -eq "progress") {
    Write-HelperLog "temp retained for manual recovery"
  }
}
