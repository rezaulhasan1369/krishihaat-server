<#
 Repeatable smoke test for a PROTECTED Vercel preview (protection stays on; `vercel curl` authenticates the request).
 Usage (PowerShell, from krishihaat-server):  .\scripts\preview-smoke.ps1 -Url https://krishihaat-a10-server-xxxx-dps25.vercel.app
 It registers one throw-away identity (e-mail ends with @cp03-test.invalid). Remove it afterwards with:
   npx tsx scripts/cleanup-temp.ts <the printed e-mail>
 Tokens and cookies are never printed.
#>
param([Parameter(Mandatory)][string]$Url, [string]$Scope = "dps25")
$ErrorActionPreference = "Stop"
$jar = Join-Path $env:TEMP "kh-smoke-jar.txt"; $out = Join-Path $env:TEMP "kh-smoke-out.txt"; Remove-Item $jar -ErrorAction SilentlyContinue
function VC($path, $extra = "") { cmd /c "npx.cmd vercel curl `"$path`" --deployment $Url --scope $Scope -- -s -m 90 -c `"$jar`" -b `"$jar`" -H `"Origin: http://localhost:3000`" $extra > `"$out`" 2> nul"; Get-Content $out -Raw }
$checks = @()
function Check($name, $ok) { $script:checks += [pscustomobject]@{ check = $name; result = $(if ($ok) { "PASS" } else { "FAIL" }) } }
Check "health" ((VC "/api/health") -match '"status":"ok"')
Check "health/db" ((VC "/api/health/db") -match '"database":"connected"')
Check "public batches" ((VC "/api/batches?perPage=2") -match '"items":\[')
Check "unauthenticated 401" ((VC "/api/users/me") -match 'UNAUTHENTICATED')
Check "invalid id 404" ((VC "/api/batches/abc") -match 'NOT_FOUND')
$email = "smoke-$([guid]::NewGuid().ToString('N').Substring(0,6))@cp03-test.invalid"
$body = Join-Path $env:TEMP "kh-smoke-body.json"; Set-Content $body "{`"name`":`"ZZ Smoke`",`"email`":`"$email`",`"password`":`"Passw0rd!x`",`"district`":`"Dhaka`"}" -Encoding ascii
$r = VC "/api/auth/sign-up/email" "-i -X POST -H `"Content-Type: application/json`" --data-binary @$body"
Check "sign-up sets Secure/SameSite=None cookie" (($r -match 'Secure') -and ($r -match 'SameSite=None'))
Check "session cookie authenticates" ((VC "/api/users/me") -match '"role":"user"')
$jwt = ((VC "/api/auth/token") | ConvertFrom-Json).token
Check "JWT issued" ($jwt -match '^eyJ')
Check "bearer JWT accepted" ((VC "/api/dashboard/user" "-H `"Authorization: Bearer $jwt`"") -match '"totalOrders"')
Check "admin route forbidden for buyer" ((VC "/api/dashboard/admin") -match 'FORBIDDEN')
Remove-Item $jar, $out, $body -ErrorAction SilentlyContinue
$checks | Format-Table -AutoSize
"Temporary identity to delete: $email"
