@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo  Ilova ishga tushirilmoqda...  http://localhost:8080
echo  Tekshirib bo'lguncha bu oynani YOPMANG.
echo.
start "" /min cmd /c "timeout /t 2 >nul & start http://localhost:8080/index.html"
where python >nul 2>nul && (python -m http.server 8080 & goto :eof)
where py >nul 2>nul && (py -m http.server 8080 & goto :eof)
echo.
echo  Python topilmadi. https://www.python.org/downloads/ dan o'rnating
echo  (o'rnatishda "Add python.exe to PATH" belgisini qo'ying) yoki
echo  VS Code'dagi Live Server kengaytmasidan foydalaning.
pause
