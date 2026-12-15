param([string]$Destination,[switch]$UpgradeOllama)
& (Join-Path $PSScriptRoot 'INSTALL-ZEN.ps1') -Destination $Destination -UpgradeOllama:$UpgradeOllama
exit $LASTEXITCODE
