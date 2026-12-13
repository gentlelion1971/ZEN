param([string]$Destination,[switch]$UpgradeOllama,[switch]$Plan,[switch]$SkipModels,[switch]$NoLaunch)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
$caption='OpenBuddy Setup and Maintenance'
function Inform($text,$icon='Information') { [void][System.Windows.Forms.MessageBox]::Show($text,$caption,'OK',$icon) }
function Get-NodePath {
 $cmd=Get-Command node.exe -ErrorAction SilentlyContinue
 $paths=@(); if($cmd){$paths+=$cmd.Source}
 $paths+=@("$env:ProgramFiles\nodejs\node.exe","$env:LOCALAPPDATA\Programs\nodejs\node.exe")
 foreach($p in $paths){if(Test-Path -LiteralPath $p){$v=& $p -p "Number(process.versions.node.split('.')[0])";if($LASTEXITCODE -eq 0 -and [int]$v -ge 22){return $p}}}
 return $null
}
try {
 $node=Get-NodePath
 if(-not $Plan){
  $msg="OpenBuddy will detect your computer, reuse working components, install missing software/models or upgrade an incompatible Ollama runtime from official sources, and build the new version before replacing the old one. Your chats and existing models will not be deleted. Downloads can be several GB. Idle background versions that support safe maintenance can close automatically; older or busy versions must be closed normally. Continue?"
  if($UpgradeOllama){$msg+="`r`nYou also requested an Ollama runtime upgrade; this may interrupt other Ollama users."}
  if([System.Windows.Forms.MessageBox]::Show($msg,$caption,'YesNo','Question') -ne 'Yes'){exit 0}
 }
 if(-not $node){
  if($Plan){throw 'Node.js 22+ is required for the diagnostic preview.'}
  if(-not (Get-Command winget.exe -ErrorAction SilentlyContinue)){throw 'Windows Package Manager is unavailable. Use the packaged OpenBuddy installer or install the current Node.js LTS once.'}
  & winget.exe install --id OpenJS.NodeJS.LTS --exact --source winget --silent --accept-package-agreements --accept-source-agreements --disable-interactivity
  if($LASTEXITCODE -ne 0){throw "Node.js installation failed ($LASTEXITCODE)"}
  $node=Get-NodePath
  if(-not $node){throw 'Node.js was installed but could not be located.'}
 }
 $env:PATH=(Split-Path -Parent $node)+';'+$env:PATH
 $a=@((Join-Path $PSScriptRoot 'scripts\install-manager.mjs'))
 if($Destination){$a+=@('--destination',$Destination)}
 if($Plan){$a+='--plan'}else{$a+='--approved'}
 if($SkipModels){$a+='--skip-models'};if($UpgradeOllama){$a+='--upgrade-ollama'};if($NoLaunch){$a+='--no-launch'}
 & $node @a
 if($LASTEXITCODE -ne 0){throw "Installation did not complete (exit $LASTEXITCODE). See the maintenance log in %LOCALAPPDATA%\OpenBuddyMaintenance."}
 if(-not $Plan){
  $record=Get-Content (Join-Path $env:LOCALAPPDATA 'OpenBuddyMaintenance\installation.json') -Raw | ConvertFrom-Json
  $report=Get-Content (Join-Path $record.path 'install-report.json') -Raw | ConvertFrom-Json
  if($report.ai.ready){Inform "OpenBuddy $($record.version) is installed and the local AI responded successfully. You can use the desktop shortcut."}
  else{Inform "OpenBuddy $($record.version) is installed, but local AI setup is incomplete: $($report.ai.reason)`r`nLog: $($record.log)" 'Warning'}
 }
} catch {Inform $_.Exception.Message 'Error'; Write-Error $_.Exception.Message; exit 1}
