@echo off
rem Lance le site en mode test SumUp (base de test, accessible uniquement depuis ce PC).
rem Double-cliquez sur ce fichier, ou lancez-le depuis un terminal. Ctrl+C pour arrêter.
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if not exist ".env.local" (
  echo [ERREUR] Fichier .env.local introuvable : le mode test SumUp n'est pas configuré.
  goto :fin
)

rem Vérifie que les valeurs obligatoires sont remplies, sans jamais afficher la clé
for %%V in (SUMUP_API_KEY SUMUP_MERCHANT_CODE ADMIN_PASSWORD) do (
  findstr /r /c:"^%%V=\"..*\"" ".env.local" >nul || (
    echo [ERREUR] %%V est vide dans .env.local : ouvrez-le avec "notepad .env.local" et renseignez-le.
    goto :fin
  )
)

echo.
echo === Mode test SumUp : base data\sumup-test.db ===
echo Si un autre serveur de dev tourne encore, arrêtez-le d'abord (Ctrl+C dans sa fenêtre).
echo.

call npx prisma generate || (
  echo [ERREUR] prisma generate a échoué : un serveur de dev tourne-t-il encore ?
  goto :fin
)

echo.
echo Site : http://127.0.0.1:3000   (compte admin : ADMIN_EMAIL / ADMIN_PASSWORD de .env.local)
echo.
rem -H 127.0.0.1 : le site n'est pas joignable depuis les autres appareils du réseau
call npx next dev -H 127.0.0.1

:fin
echo.
pause
