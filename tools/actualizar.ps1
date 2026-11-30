# Actualiza precios, horarios y fotos de Rappi y regenera el catálogo.
# Cada corrida suma un día al historial de precios (data/prices/AAAA-MM-DD.json).
#
#   powershell -ExecutionPolicy Bypass -File tools\actualizar.ps1
#
# Conviene correrlo de día: de noche Rappi no muestra el menú de los locales cerrados y algunos
# muestran uno reducido. Para que corra solo y publique, ver tools\publicar.ps1.

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$scrape = 'C:\Users\gonza\Documents\Brainrot 2\rappi_todos_productos_billinghurst_1292.json'
$google = 'C:\Users\gonza\Documents\Brainrot 2\reputacion_restaurantes_billinghurst_1292.md'
$prefs  = 'C:\Users\gonza\Documents\Brainrot 2\preferencias_comida_usuario.json'

Set-Location $root
# Las páginas de más de 20 horas se vuelven a pedir. No se borran: lo nuevo se mezcla con lo
# conocido, así un local cerrado no pierde sus fotos.
node tools/fetch-rappi-pages.mjs $scrape --max-age-hours 20
if ($LASTEXITCODE -ne 0) { throw 'Falló la descarga de páginas' }
node tools/import-rappi.mjs $scrape --google $google --prefs $prefs
if ($LASTEXITCODE -ne 0) { throw 'Falló la importación' }

# Otras direcciones (data/zonas.json): menús de la lista relevada desde Chrome, bajados como invitado.
# Una zona que falla no frena a las demás ni a Billinghurst.
$zonas = (Get-Content data\zonas.json -Raw -Encoding UTF8 | ConvertFrom-Json).zonas | Where-Object { $_.catalog -ne 'data/rappi-catalog.json' }
foreach ($z in $zonas) {
  node tools/actualizar-zona.mjs $z.id --max-age-hours 20
  if ($LASTEXITCODE -ne 0) { Write-Output "Falló la descarga de la zona $($z.id)"; continue }
  node tools/import-zona.mjs $z.id
  if ($LASTEXITCODE -ne 0) { Write-Output "Falló la importación de la zona $($z.id)" }
}
# Node 24 toma una carpeta como archivo de test: se le pasa el patrón.
node --test "tests/*.test.js"
if ($LASTEXITCODE -ne 0) { throw 'Fallaron los tests' }
