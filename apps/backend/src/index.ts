// ============================================================
// Chlenix Backend API — точка входа
// Импортирует ядро (app, middleware) и все доменные маршруты,
// затем запускает HTTP-сервер.
// ============================================================
import { app } from './core.js';
import './routes/health.js';
import './routes/auth.js';
import './routes/users.js';
import './routes/organizations.js';
import './routes/employees.js';
import './routes/virtualization.js';
import './routes/directories.js';
import './routes/joinrequests.js';
import './routes/equipment.js';
import './routes/audit.js';
import './routes/settings.js';

import { serve } from '@hono/node-server';
import { log, prisma } from './core.js';
import { applyRuntimeSettings } from './mailer.js';

const PORT = parseInt(process.env.PORT || '4000', 10);

async function start() {
  // Повторные попытки подключения к БД: postgres может ещё подниматься,
  // а nginx без запущенного backend отдавал бы 502 на все /api/*
  const maxRetries = 30;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await prisma.$connect();
      log.info('Connected to PostgreSQL');
      // Настройки почты из БД поверх переменных окружения (админ-панель)
      await applyRuntimeSettings(prisma as any);
      break;
    } catch (error) {
      if (attempt === maxRetries) {
        log.error(`Failed to connect to PostgreSQL after ${maxRetries} attempts`, error);
        process.exit(1);
      }
      log.info(`PostgreSQL not ready (attempt ${attempt}/${maxRetries}), retrying in 2s...`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  try {
    serve({
      fetch: app.fetch,
      port: PORT,
    });

    log.info(`Chlenix Backend API listening on port ${PORT}`);
  } catch (error) {
    log.error('Failed to start server', error);
    process.exit(1);
  }
}

start();

