import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.js';
import { apiRouter } from './routes/api.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../public');

const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Basic security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// REST API
app.use('/api', apiRouter);

// Static webmail frontend
app.use(express.static(publicDir));

// Fallback to SPA index.html for non-API GET routes
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(publicDir, 'index.html'));
});

// Centralized JSON error handler
app.use((err, _req, res, _next) => {
  const status = Number(err.status) >= 400 && Number(err.status) < 600 ? err.status : 500;
  res.status(status).json({
    error: err.message || 'Lỗi hệ thống không xác định',
    code: err.code || 'internal_error',
  });
});

app.listen(config.port, config.host, () => {
  console.log(`\n  Outlook / Hotmail Token Webmail đang chạy tại:`);
  console.log(`  -> http://${config.host}:${config.port}\n`);
});
