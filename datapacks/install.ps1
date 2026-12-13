# Installs the Life Test data pack into a world: .\datapacks\install.ps1 "<path to the world folder>"
param(
    [Parameter(Mandatory = $true)][string]$WorldPath
)

$source = Join-Path $PSScriptRoot 'life_test'
if (-not (Test-Path (Join-Path $WorldPath 'level.dat'))) {
    Write-Error "No level.dat in '$WorldPath'. Give the world folder, e.g. $env:APPDATA\.minecraft\saves\<World>."
    exit 1
}
$packs = Join-Path $WorldPath 'datapacks'
New-Item -ItemType Directory -Force $packs | Out-Null
$target = Join-Path $packs 'life_test'
if (Test-Path $target) { Remove-Item -Recurse -Force $target }
Copy-Item -Recurse $source $target
Write-Host "Installed life_test into $target"
Write-Host 'In game (cheats on): /reload, then /datapack list enabled should show "file/life_test".'
Write-Host 'Set the difficulty to Easy or Normal: /difficulty normal'
