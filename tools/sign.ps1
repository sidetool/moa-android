# Personal signing only. The private key never enters a checkout, cache or Gradle process.
param([switch]$CreateSigningKey)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$dir = Join-Path $HOME '.android/moa-android'
$store = Join-Path $dir 'personal.p12'
$secret = Join-Path $dir 'personal.dpapi'
$provision = $false
$java = Join-Path $env:JAVA_HOME 'bin/java.exe'
$keytool = Join-Path $env:JAVA_HOME 'bin/keytool.exe'
$signer = Join-Path $env:ANDROID_HOME 'build-tools/36.0.0/lib/apksigner.jar'
$output = Join-Path (Split-Path $PSScriptRoot) 'app/build/outputs/apk/personal'
$unsigned = Join-Path $output 'app-personal-unsigned.apk'
$signed = Join-Path $output 'app-personal.apk'
foreach ($file in $unsigned, $java, $signer, $keytool) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing $file" }
}
if (!(Test-Path -LiteralPath $dir)) {
    if (!$CreateSigningKey) { throw 'Restore the original personal signing key, or use -CreateSigningKey on a first build.' }
    New-Item -ItemType Directory -Path $dir | Out-Null
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = Get-Acl $dir
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
    Set-Acl -Path $dir -AclObject $acl
    $random = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($random) } finally { $rng.Dispose() }
    $sealed = [Security.Cryptography.ProtectedData]::Protect($random, $null, 'CurrentUser')
    [IO.File]::WriteAllBytes($secret, $sealed)
    [Array]::Clear($random, 0, $random.Length)
    $provision = $true
}
if (!(Test-Path -LiteralPath $secret) -or (!$provision -and !(Test-Path -LiteralPath $store))) {
    throw 'Signing files incomplete. Restore the original signing files. Never replace a key for an installed build.'
}
try {
    $clear = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($secret), $null, 'CurrentUser')
    $env:MOA_PERSONAL_SIGN_PASS = [Convert]::ToBase64String($clear)
    [Array]::Clear($clear, 0, $clear.Length)
    if ($provision) {
        & $keytool -genkeypair -alias moa -keystore $store -storetype PKCS12 -storepass:env MOA_PERSONAL_SIGN_PASS `
            -keyalg RSA -keysize 3072 -validity 15000 -dname 'CN=MOA Personal Android' -noprompt
        if ($LASTEXITCODE) { throw 'Unable to generate the personal signing key.' }
    }
    & $java -jar $signer sign --ks $store --ks-key-alias moa --ks-pass env:MOA_PERSONAL_SIGN_PASS `
        --v4-signing-enabled false --out $signed $unsigned
    if ($LASTEXITCODE) { throw 'APK signing failed.' }
} finally { Remove-Item Env:MOA_PERSONAL_SIGN_PASS -ErrorAction SilentlyContinue }
& $java -jar $signer verify --verbose --print-certs $signed
if ($LASTEXITCODE) { throw 'APK signature verification failed.' }
Write-Host "Personal APK: $signed"
Write-Host "SHA256: $((Get-FileHash $signed).Hash)"
