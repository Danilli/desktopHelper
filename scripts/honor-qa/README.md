# Honor QA stand: hq_worker + honor_qa.py

Воркер для удалённого управления тестовым Windows-стендом Honor (сессия 1, пользователь Danich) и Python-клиент к нему.
Работает в обход отсутствия RDP: line-JSON TCP на `127.0.0.1:8877` внутри сессии + SSH-туннель до VPS.

## Состав
- `hq_worker.ps1` — PowerShell-воркер (запускается в session 1, например планировщиком `HonorQA` →
  `wscript //B //Nologo "C:\ProgramData\YUI\run_hq_hidden.vbs"`). Слушает `0.0.0.0:8877` (доступ через туннель).
  Команды: `ping`, `window`, `foreground`, `focus`, `shot`, `click`, `move`, `drag`, `scroll`, `type`, `key`, `launch`,
  `uia_snapshot`, `uia_find`.
- `honor_qa.py` — CLI-клиент (VPS): `ping`, `shot`, `windows`, `click`, `move`, `drag`, `scroll`, `type`, `key`,
  `launch`, `focus`, `fg`, `uia`, `uia-find`. Порт туннеля по умолчанию `127.0.0.1:13391`
  (`HONOR_QA_HOST` / `HONOR_QA_PORT`).

## UIA-команды (вариант 2: нативный UIA без внешних бинарей)
- `uia_snapshot {"cmd":"uia_snapshot","hwnd":<long>,"max_nodes":300}` — без `hwnd` берёт окно на переднем плане.
  Возвращает `{ok, hwnd, name, role, bounds, count, truncated, ms, nodes:[{role,name,bounds:{x,y,width,height},
  offscreen,enabled,depth}]}`. Обход — BFS `TreeWalker.ControlViewWalker`, глубина ≤14, лимит `max_nodes`
  (по умолчанию 200). `ms` — время работы UIA (C#) внутри воркера.
- `uia_find {"cmd":"uia_find","text":"Закрыть","hwnd":...}` — до 10 совпадений `{role,name,bounds,cx,cy}` (центр для клика).
- Все UIA-чтения идут через `AutomationElement.Current.*` и `AutomationElementMode.Full`: при `CacheRequest` +
  `Mode.None` TreeWalker не отдаёт детей (0 узлов), а `Cached.*`-свойства пустые.
- Ответ `uia_snapshot` отдаётся «сырым» JSON (`__raw`) — без `ConvertFrom-Json`/`ConvertTo-Json` в PowerShell.

## Установка / обновление на стенде
1. Скопировать `hq_worker.ps1` в `C:\ProgramData\YUI\hq_worker.ps1` (старый сохранить как `hq_worker.orig.ps1`).
2. Убедиться, что `C:\ProgramData\YUI\run_hq_hidden.vbs` запускает именно `hq_worker.ps1`.
3. Перезапустить воркер в session 1 (старый убить `taskkill /PID <pid> /F`), проверить `honor_qa.py ping`.

## Туннель (VPS → Honor)
```
ssh -f -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 -o ServerAliveCountMax=3 \
    -L 127.0.0.1:13391:127.0.0.1:8877 honor
```

## Замеры (Honor, 26.12.2026, N=25 на окно, p50 мс / узлов / с именем)
| Окно | наш воркер | DeskDive v0.5.1 |
|---|---|---|
| Блокнот | 102 / 77 / 370 | 41 / 19 / 315 |
| Калькулятор (UWP) | 59 / 55 / 153 | 4 / 1 / 132 |
| Проводник | 172 / 148 / 626 | 117 / 52 / 500 |
| YUI (Tauri) | 13 / 4 / 85 | 4 / 2 / 131 |
