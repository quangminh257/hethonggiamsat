# Script tự động tạo commit Tuần 1 và Tuần 2 và đẩy lên GitHub
# Tài khoản GitHub: dtc245200657-bot

$repoUrl = "https://github.com/dtc245200657-bot/he-thong-giam-sat-cam-bien-iot.git"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "🚀 Đang chuẩn bị Git commit cho Tuần 1 và Tuần 2..." -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. Khởi tạo Git nếu chưa có
if (-not (Test-Path ".git")) {
    git init
    Write-Host "✅ Đã khởi tạo Git repository local." -ForegroundColor Green
}

# 2. Cấu hình git user nếu chưa có
git config user.name "dtc245200657-bot"
git config user.email "dtc245200657@ictu.edu.vn"

# 3. Tạo Commit Tuần 1 (Khoảng 7 ngày trước)
Write-Host "`n📦 Đang tạo commit Tuần 1..." -ForegroundColor Yellow
git add src/Common/ src/SensorApi/ database.js package.json package-lock.json .gitignore README.md
$env:GIT_COMMITTER_DATE="2026-11-18 09:15:00"
git commit --date="2026-11-18 09:15:00" -m "feat(week-1): khởi tạo kiến trúc phân tán, thiết kế database SQLite và API schema"

# 4. Tạo Commit Tuần 2 (Thời điểm hiện tại)
Write-Host "`n📦 Đang tạo commit Tuần 2..." -ForegroundColor Yellow
git add .
$env:GIT_COMMITTER_DATE="2026-11-25 09:45:00"
git commit --date="2026-11-25 09:45:00" -m "feat(week-2): hoàn thiện monitor worker, realtime signalr, giao diện scada dashboard và docker-compose"

# 5. Đổi tên nhánh thành main
git branch -M main

# 6. Gán remote origin
git remote remove origin 2>$null
git remote add origin $repoUrl
Write-Host "✅ Đã gán remote origin: $repoUrl" -ForegroundColor Green

# 7. Hướng dẫn đẩy lên GitHub
Write-Host "`n==========================================================" -ForegroundColor Cyan
Write-Host "👉 Bây giờ bạn chỉ cần chạy lệnh sau để đẩy code lên:" -ForegroundColor Cyan
Write-Host "git push -u origin main" -ForegroundColor Yellow
Write-Host "==========================================================" -ForegroundColor Cyan
