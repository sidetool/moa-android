param([Parameter(Mandatory)][string]$Serial)
$ErrorActionPreference = 'Stop'
if ($Serial -notmatch '^emulator-[0-9]+$') { throw "Select a disposable emulator" }
$adb = "$env:ANDROID_HOME/platform-tools/adb.exe"
$app = "com.sidetool.moa.android"
$pkg = (& $adb -s $Serial shell pm path $app | Select-Object -First 1).Trim().Replace("package:","").Replace("/base.apk","")
$runtime = (& $adb -s $Serial shell run-as $app ls no_backup/runtime | Where-Object { $_ -match '^[0-9a-f]{64}$' } | Select-Object -First 1).Trim()
if (!$pkg.StartsWith("/data/app/") -or !$runtime) { throw "Run the debug app first" }
$bin = "$pkg/lib/x86_64"
& $adb -s $Serial push "$PSScriptRoot/archives-smoke.mjs" /data/local/tmp/moa-archives.mjs
& $adb -s $Serial push "$PSScriptRoot/device-smoke.mjs" /data/local/tmp/moa-smoke.mjs
$cmd = "cd no_backup/runtime/$runtime && cp /data/local/tmp/moa-smoke.mjs smoke.mjs && cp /data/local/tmp/moa-archives.mjs archives-smoke.mjs && TMPDIR=/data/data/$app/cache LD_LIBRARY_PATH=$bin $bin/libmoa.so smoke.mjs; status=`$?; rm -f smoke.mjs archives-smoke.mjs; exit `$status"
& $adb -s $Serial shell "run-as $app sh -c '$cmd'"
$code = $LASTEXITCODE
& $adb -s $Serial shell rm -f /data/local/tmp/moa-smoke.mjs /data/local/tmp/moa-archives.mjs
exit $code
