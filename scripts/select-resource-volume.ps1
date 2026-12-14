# Shared by the Windows installer and the desktop application.
$ErrorActionPreference='Stop'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$name='ZEN Shared-'+$sid.Value
$drives=[IO.DriveInfo]::GetDrives() | Where-Object {
  $_.DriveType -eq 'Fixed' -and $_.IsReady -and $_.DriveFormat -eq 'NTFS' -and
  $_.Name.Substring(0,2) -ne $env:SystemDrive
} | Sort-Object AvailableFreeSpace -Descending
foreach($disk in $drives){
  try {
    if($env:ZEN_REQUESTED_DRIVE -and ($disk.Name -ne $env:ZEN_REQUESTED_DRIVE -or $disk.AvailableFreeSpace -lt 12GB)){continue}
    $target=[IO.Path]::Combine($disk.Name,$name)
    if($env:ZEN_SAVED_ROOT -and $env:ZEN_SAVED_ROOT -ne $target){continue}
    if(![IO.Directory]::Exists($target)){
      if($env:ZEN_SAVED_ROOT -or $disk.AvailableFreeSpace -lt 12GB){continue}
      $acl=New-Object Security.AccessControl.DirectorySecurity
      $acl.SetAccessRuleProtection($true,$false)
      $acl.SetOwner($sid)
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
      [void][IO.Directory]::CreateDirectory($target,$acl)
    }
    if(([IO.File]::GetAttributes($target) -band [IO.FileAttributes]::ReparsePoint) -ne 0){continue}
    $acl=Get-Acl -LiteralPath $target
    if(!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){continue}
    $rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
    if($rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow'){continue}
    $probe=[IO.Path]::Combine($target,[IO.Path]::GetRandomFileName())
    [IO.File]::Open($probe,'CreateNew','Write','None').Dispose()
    [IO.File]::Delete($probe)
    Write-Output $target
    break
  }catch{continue}
}
