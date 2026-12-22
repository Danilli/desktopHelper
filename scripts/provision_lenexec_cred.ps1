# Provision the Windows Credential Manager entry `yui.lenexec` (generic, blob = JSON {"token","owner"}).
# YUI's native layer (src-tauri/src/lenexec.rs) reads it to call LenExec /confirm and /panic.
# Keys are taken from LenExec's own secrets file (same machine, same user) - nothing is printed.
#   powershell -NoProfile -ExecutionPolicy Bypass -File provision_lenexec_cred.ps1
$ErrorActionPreference = 'Stop'

$secrets = Join-Path $env:LOCALAPPDATA 'LenExec\secrets.json'
if (-not (Test-Path -LiteralPath $secrets)) { Write-Output "FATAL: secrets file not found: $secrets"; exit 1 }
$raw = Get-Content -LiteralPath $secrets -Raw -Encoding UTF8 | ConvertFrom-Json
$token = [string]$raw.token
$owner = [string]$raw.owner
if (-not $token -or -not $owner) { Write-Output 'FATAL: secrets.json has no token/owner'; exit 1 }

$blobText = (@{ token = $token; owner = $owner } | ConvertTo-Json -Compress)
$blob = [Text.Encoding]::UTF8.GetBytes($blobText)

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class YuiCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWriteW(ref CREDENTIAL cred, uint flags);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredReadW(string target, uint type, uint flags, out IntPtr cred);
  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern bool CredFree(IntPtr buf);

  public static int Write(string target, string user, byte[] blob) {
    CREDENTIAL c = new CREDENTIAL();
    c.Type = 1; // CRED_TYPE_GENERIC
    c.TargetName = target;
    c.UserName = user;
    c.Comment = "YUI -> LenExec (L2 confirm, STOP)";
    c.CredentialBlobSize = (uint)blob.Length;
    c.CredentialBlob = Marshal.AllocHGlobal(blob.Length);
    Marshal.Copy(blob, 0, c.CredentialBlob, blob.Length);
    c.Persist = 2; // CRED_PERSIST_LOCAL_MACHINE
    bool ok = CredWriteW(ref c, 0);
    int err = ok ? 0 : Marshal.GetLastWin32Error();
    Marshal.FreeHGlobal(c.CredentialBlob);
    return err;
  }
  public static int ReadSize(string target) {
    IntPtr p;
    if (!CredReadW(target, 1, 0, out p)) return -1;
    // CredentialBlobSize is the 6th field: read it via the struct
    CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
    int n = (int)c.CredentialBlobSize;
    CredFree(p);
    return n;
  }
}
"@

$userName = [Environment]::UserName
$err = [YuiCred]::Write('yui.lenexec', $userName, $blob)
if ($err -ne 0) { Write-Output ("FATAL: CredWriteW failed win32=" + $err); exit 1 }
$n = [YuiCred]::ReadSize('yui.lenexec')
Write-Output ("OK: credential yui.lenexec written user=" + $userName + " blob_bytes=" + $blob.Length + " readback_bytes=" + $n)
