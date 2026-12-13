// Build the single-file source bootstrap. This embeds the exact release ZIP
// and SHA-256, not a network URL or an arbitrary script from the internet.
// This is an unsigned development installer, not the signed NSIS release.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const [archive,output]=process.argv.slice(2);
if(!archive||!output)throw Error('Usage: node scripts/make-windows-source-installer.mjs release.zip Setup.cmd');
const data=fs.readFileSync(archive);const hash=createHash('sha256').update(data).digest('hex');
const command="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms; $tmp=$null; $rc=1; try { $tmp=Join-Path ([IO.Path]::GetTempPath()) ('OpenBuddy-Setup-'+[guid]::NewGuid()); [void][IO.Directory]::CreateDirectory($tmp); $b=New-Object Text.StringBuilder; $read=$false; foreach($line in [IO.File]::ReadAllLines($env:OB_SELF)){ if($line -eq '::OB-PAYLOAD-BEGIN'){$read=$true;continue}; if($read){if($line -eq '::OB-PAYLOAD-END'){break}; if($line.StartsWith('::')){[void]$b.Append($line.Substring(2))}}}; if(-not $read){throw 'Installer payload missing'}; $z=Join-Path $tmp 'release.zip'; [IO.File]::WriteAllBytes($z,[Convert]::FromBase64String($b.ToString())); if((Get-FileHash -LiteralPath $z -Algorithm SHA256).Hash.ToLowerInvariant() -ne '"+hash+"'){throw 'Release checksum mismatch. Download the installer again.'}; $src=Join-Path $tmp 'release'; Expand-Archive -LiteralPath $z -DestinationPath $src -Force; & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $src 'INSTALL-OPENBUDDY.ps1'); $rc=$LASTEXITCODE } catch { [void][System.Windows.Forms.MessageBox]::Show($_.Exception.Message,'OpenBuddy Setup','OK','Error'); $rc=1 } finally { if($tmp -and (Test-Path -LiteralPath $tmp)){Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue} }; exit $rc";
const head=['@echo off','setlocal DisableDelayedExpansion','rem OpenBuddy self-extracting source installer. The archive is verified before execution.','set "OB_SELF=%~f0"','powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "'+command+'"','exit /b %errorlevel%','::OB-PAYLOAD-BEGIN'];
const payload=data.toString('base64').match(/.{1,120}/g).map(x=>'::'+x);fs.writeFileSync(output,[...head,...payload,'::OB-PAYLOAD-END',''].join('\r\n'),'ascii');console.log(path.basename(output),hash);
