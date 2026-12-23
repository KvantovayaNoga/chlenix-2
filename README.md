# 🖥 Chlenix 2 — IT Asset Management (ITAM/CMDB)

Переписанный с нуля (best-practice) учёт ИТ-активов, сотрудников, организаций и виртуальной инфраструктуры.
Стек: **React 18 + Vite + Tailwind** (SPA) · **Hono + Prisma + PostgreSQL 16** (REST API) · Docker Compose.

## Архитектура

```
chlenix-2/
├── apps/
│   ├── web/src/            # React SPA (pages, components, hooks, api client)
│   └── backend/            # Hono API (TypeScript, ESM)
│       ├── src/core.ts     # общий слой: auth, RBAC-константы, prisma, хелперы
│       ├── src/routes/     # модули роутов: auth, users, employees, equipment,
│       │                   # organizations, directories, virtualization,
│       │                   # joinrequests, settings, audit, health
│       ├── prisma/         # schema.prisma + миграции
│       └── scripts/seed-rbac-test.cjs
├── tests/rbac-matrix.sh    # интеграционная RBAC-матрица (~90 HTTP-проверок)
├── docker-compose.yml      # postgres + backend + frontend(nginx)
├── deploy.sh               # деплой: ./deploy.sh docker | bare | check
├── Dockerfile              # фронтенд: vite build → nginx
└── DEPLOY.md QUICKSTART.md
```

## Роли и права (RBAC)

| Роль | Читает | Может изменять |
|---|---|---|
| **admin** | всё | всё, включая пользователей, настройки, роли |
| **hr_specialist** | всё кадровое | сотрудники, организации, отделы/должности/филиалы, заявки на вступление; НЕ серверы/ЦОД/оборудование-create |
| **sysadmin** | инфраструктура | серверы, ВМ, кластеры, ЦОД, инфраструктурное оборудование; НЕ кадры/пользователи |
| **materially_responsible** | справочно | только закрепление/снятие оборудования за сотрудниками |
| **viewer** | общая информация | ничего; карточку чужого ПК не видит (403), видит только своё железо |

Ключевые гарантии (подтверждены тестами):
- Смена роли пользователя — только под `admin` (privilege escalation невозможен).
- `GET /api/users` — только `admin`.
- Список/карточка оборудования для viewer/MOL ограничены `equipmentVisibilityWhere` (своё или закреплённое).
- Любая мутация под `viewer` → 403.

### Прогон матрицы прав

```bash
# локально: поднять БД+сервер, засеять тестовых юзеров всех ролей
node apps/backend/scripts/seed-rbac-test.cjs
BASE_URL=http://localhost:4000 ./tests/rbac-matrix.sh   # ожидаем: FAIL=0
```

## Быстрый старт (Docker)

```bash
cp .env.example .env        # заполнить POSTGRES_PASSWORD, JWT_SECRET
./deploy.sh docker          # или: docker compose up -d --build
# UI: http://<host>:80 , API: http://<host>/api/health
```

Голый сервер (Ubuntu/Debian/Astra): см. [DEPLOY.md](DEPLOY.md) — требования к ПО, systemd, nginx, `./deploy.sh bare`.

## Разработка

```bash
npm install && npm run dev                 # фронт :3000 (proxy /api → :4000)
cd apps/backend && npm i && npx prisma generate && npm run dev
npm run typecheck                          # веб TS
(cd apps/backend && npm run build)         # бэк TS
```
