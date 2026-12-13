param([string]$Destination,[switch]$UpgradeOllama)
& (Join-Path $PSScriptRoot 'INSTALL-OPENBUDDY.ps1') -Destination $Destination -UpgradeOllama:$UpgradeOllama
exit $LASTEXITCODE
