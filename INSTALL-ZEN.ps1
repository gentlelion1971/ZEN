param([string]$Destination,[switch]$UpgradeOllama,[switch]$Plan,[switch]$SkipModels,[switch]$Launch,[switch]$NoLaunch,[switch]$Recover)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
$caption='ZEN Setup and Maintenance'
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
 $receipt=Join-Path $env:LOCALAPPDATA 'ZENMaintenance\installation.json.pending'
 $recoveryRequested=$Recover -or ((-not $Plan) -and (Test-Path -LiteralPath $receipt))
 if($Recover -and $Plan){throw 'Choose recovery or diagnostic planning, not both.'}
 if($recoveryRequested){
  if(-not $node){throw 'Recovery requires the existing Node.js 22+ runtime. No software was installed or changed.'}
  $msg="An installation recovery was requested. ZEN will restore the previous application files only if the recorded transaction can be verified. Close the affected ZEN window first. Existing chats, credentials and model files will not be moved. Recovery does not start a new installation. Continue?"
  if([System.Windows.Forms.MessageBox]::Show($msg,$caption,'YesNo','Question') -ne 'Yes'){exit 0}
  & $node (Join-Path $PSScriptRoot 'scripts\install-manager.mjs') --approved --recover
  if($LASTEXITCODE -ne 0){throw 'Recovery stopped. The transaction files have been kept for review; do not delete them.'}
  Inform 'Recovery check completed. Any verified prior application was restored, or the previous transaction was already committed. Run the installer again if you want to install a new version.'
  exit 0
 }
 if(-not $Plan){
  $msg="ZEN will detect your computer, reuse working components, install missing software/models from official sources, and build the new version before replacing the old one. Your chats and existing models will not be deleted. Downloads can be several GB. Save your work first. Setup fully stops the installed ZEN (including its background/tray processes) before installation begins, and checks again before replacing files; if ZEN does not quit gracefully, setup will force-close this installation. Unsaved work may be lost. Continue?"
  if($UpgradeOllama){$msg+="`r`nYou also requested an Ollama runtime upgrade; this may interrupt other Ollama users."}
  if([System.Windows.Forms.MessageBox]::Show($msg,$caption,'YesNo','Question') -ne 'Yes'){exit 0}
 }
 if(-not $node){
  if($Plan){throw 'Node.js 22+ is required for the diagnostic preview.'}
  if(-not (Get-Command winget.exe -ErrorAction SilentlyContinue)){throw 'Windows Package Manager is unavailable. Use the packaged ZEN installer or install the current Node.js LTS once.'}
  & winget.exe install --id OpenJS.NodeJS.LTS --exact --source winget --silent --accept-package-agreements --accept-source-agreements --disable-interactivity
  if($LASTEXITCODE -ne 0){throw "Node.js installation failed ($LASTEXITCODE)"}
  $node=Get-NodePath
  if(-not $node){throw 'Node.js was installed but could not be located.'}
 }
 $env:PATH=(Split-Path -Parent $node)+';'+$env:PATH
 $a=@((Join-Path $PSScriptRoot 'scripts\install-manager.mjs'))
 if($Destination){$a+=@('--destination',$Destination)}
 if($Plan){$a+='--plan'}else{$a+='--approved'}
 if($SkipModels){$a+='--skip-models'};if($UpgradeOllama){$a+='--upgrade-ollama'};if($Launch -and -not $NoLaunch){$a+='--launch'}else{$a+='--no-launch'}
 & $node @a
 if($LASTEXITCODE -ne 0){throw "Installation did not complete (exit $LASTEXITCODE). See the maintenance log in %LOCALAPPDATA%\ZENMaintenance."}
 if(-not $Plan){
  $record=Get-Content (Join-Path $env:LOCALAPPDATA 'ZENMaintenance\installation.json') -Raw | ConvertFrom-Json
  $report=Get-Content (Join-Path $record.path 'install-report.json') -Raw | ConvertFrom-Json
  $summary=@("ZEN $($record.version) application installation completed. ZEN was not started and no ZEN processes remain running; launch it from the desktop shortcut when ready.")
  if($report.readiness -and $report.readiness.capabilities){
   $summary+=@($report.readiness.capabilities.PSObject.Properties | ForEach-Object {"$($_.Name): $($_.Value.status)"})
   $summary+='Deferred capabilities have not been verified. Continue setup in ZEN.'
  } elseif($report.ai.ready){$summary+='Local AI answered a smoke probe. Other capabilities are not verified.'}
  else{$summary+="Local AI setup is incomplete: $($report.ai.reason)"}
  $summary+="Log: $($record.log)"
  Inform ($summary -join "`r`n") 'Warning'
 }
} catch {Inform $_.Exception.Message 'Error'; Write-Error $_.Exception.Message; exit 1}
