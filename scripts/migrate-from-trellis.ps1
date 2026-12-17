# Windows 一键从 Trellis / TLL 迁移到 Pinni（默认预览；加 --apply 执行）
# 示例：.\scripts\migrate-from-trellis.ps1 E:\your\project
#       .\scripts\migrate-from-trellis.ps1 E:\your\project --apply --user lomoyun
$script = Join-Path $PSScriptRoot "migrate.mjs"
& node $script @args
exit $LASTEXITCODE
