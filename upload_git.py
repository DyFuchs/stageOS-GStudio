# Verifica se há alterações
$status = git status --porcelain
if (-not $status) {
    Write-Host "Nenhuma alteração para enviar." -ForegroundColor Yellow
    exit
}

git status -s

# Pede a mensagem de commit (usa data/hora se ficar em branco)
$msg = Read-Host "Mensagem do commit (Enter para padrão)"
if ([string]::IsNullOrWhiteSpace($msg)) {
    $msg = "Update StageOS - $(Get-Date -Format 'yyyy-MM-dd HH:mm')"
}

# Adiciona, commita e envia para a branch atual
$branch = git rev-parse --abbrev-ref HEAD
git add .
git commit -m "$msg"
git push origin $branch